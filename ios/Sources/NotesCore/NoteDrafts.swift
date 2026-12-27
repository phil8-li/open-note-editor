import Foundation

public enum NoteFailure: Error, Hashable, Sendable {
    case offline, timedOut, permissionDenied, notFound, unsupported, cancelled, stale
    /// Localized by the host, no note text.
    case service(message: String)

    /// Nil when the error does not say whether the write arrived.
    static func known(_ error: any Error) -> NoteFailure? {
        if let failure = error as? NoteFailure { return failure }
        if error is CancellationError { return .cancelled }
        let error = error as NSError
        guard error.domain == "NSURLErrorDomain" else { return nil }
        switch error.code {
        case -1001: return .timedOut
        case -1009, -1004, -1003: return .offline
        case -999: return .cancelled
        default: return nil
        }
    }
    static func from(_ error: any Error) -> NoteFailure { known(error) ?? .service(message: "") }
}

public struct NoteSnapshot: Equatable, Sendable {
    public var file: NoteFile
    public var version: NoteVersion
    public init(file: NoteFile, version: NoteVersion) {
        self.file = file
        self.version = version
    }
}

public struct NoteConflict: Equatable, Sendable {
    public let base: NoteSnapshot?
    public let local: NoteFile
    public let server: NoteSnapshot
    public init(base: NoteSnapshot?, local: NoteFile, server: NoteSnapshot) {
        self.base = base
        self.local = local
        self.server = server
    }
}

public struct NoteDraft: Equatable, Sendable {
    public let key: NoteDocumentKey
    public var base: NoteSnapshot?
    public var file: NoteFile
    /// A save was sent and its answer never came.
    public var pendingOperationID: NoteOperationID?
    public var updatedAt: Date
    /// What was sent under `pendingOperationID`. `file` can already be newer, and an id always has one payload.
    public var pendingFile: NoteFile?
    public init(key: NoteDocumentKey, base: NoteSnapshot?, file: NoteFile, pendingOperationID: NoteOperationID?, updatedAt: Date, pendingFile: NoteFile? = nil) {
        self.pendingFile = pendingFile
        self.key = key
        self.base = base
        self.file = file
        self.pendingOperationID = pendingOperationID
        self.updatedAt = updatedAt
    }
}

public protocol NoteDraftStoring: Sendable {
    func save(_ draft: NoteDraft) async throws
    func load(_ key: NoteDocumentKey) async throws -> NoteDraft?
    func remove(_ key: NoteDocumentKey) async throws
    func keys(in scope: NoteScope) async throws -> [NoteDocumentKey]
}

/// One file for each draft and one folder for each account and workspace. The names are hashes, so no id is visible in a path.
public actor NoteOfflineDraftStore: NoteDraftStoring {
    private let directory: URL

    public init(directory: URL) { self.directory = directory }

    private func name(_ parts: String...) -> String {
        // Length prefixes keep ("a/b", "c") and ("a", "b/c") apart.
        SHA256Digest.hex(Array(parts.map { "\($0.utf8.count):\($0)" }.joined().utf8))
    }
    private func folder(_ scope: NoteScope) -> URL {
        directory.appendingPathComponent(name(scope.accountID, scope.workspaceID), isDirectory: true)
    }
    private func file(_ key: NoteDocumentKey) -> URL {
        folder(key.scope).appendingPathComponent(name(key.documentID) + ".json", isDirectory: false)
    }

    public func save(_ draft: NoteDraft) async throws {
        let data = try Self.json(draft).serialized()
        try FileManager.default.createDirectory(at: folder(draft.key.scope), withIntermediateDirectories: true)
        #if os(iOS)
        try data.write(to: file(draft.key), options: [.atomic, .completeFileProtectionUnlessOpen])
        #else
        try data.write(to: file(draft.key), options: .atomic)
        #endif
    }

    /// Throws for a damaged file, and puts it aside, so that the next draft does not replace it.
    public func load(_ key: NoteDocumentKey) async throws -> NoteDraft? {
        let url = file(key)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let data = try Data(contentsOf: url)
        do {
            let draft = try Self.draft(from: data)
            return draft.key == key ? draft : nil
        } catch {
            try? FileManager.default.moveItem(at: url, to: url.appendingPathExtension("\(UUID().uuidString).damaged"))
            throw error
        }
    }

    public func remove(_ key: NoteDocumentKey) async throws {
        let url = file(key)
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }

    public func keys(in scope: NoteScope) async throws -> [NoteDocumentKey] {
        let folder = folder(scope)
        guard FileManager.default.fileExists(atPath: folder.path) else { return [] }
        return try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
            .compactMap { try? Self.draft(from: Data(contentsOf: $0)).key }
            .filter { $0.scope == scope }
    }

    static func json(_ draft: NoteDraft) throws -> NoteJSON {
        var object = NoteJSONObject([
            ("draft", .number(NoteJSONNumber(1))),
            ("account", .string(draft.key.scope.accountID)),
            ("workspace", .string(draft.key.scope.workspaceID)),
            ("document", .string(draft.key.documentID)),
            ("updatedAt", .number(NoteJSONNumber(literal: "\(draft.updatedAt.timeIntervalSinceReferenceDate)")))
        ])
        if let id = draft.pendingOperationID { object["pending"] = .string(id.rawValue) }
        if let base = draft.base {
            object["baseVersion"] = .string(base.version.rawValue)
            object["base"] = try NoteDocumentCodec.json(of: base.file)
        }
        if let file = draft.pendingFile { object["pendingFile"] = try NoteDocumentCodec.json(of: file) }
        object["file"] = try NoteDocumentCodec.json(of: draft.file)
        return .object(object)
    }

    static func draft(from data: Data) throws -> NoteDraft {
        let damaged = NoteDocumentError(code: .invalidNote, message: "The saved draft is damaged.")
        guard let object = try NoteJSON.parse(data).objectValue, object["draft"]?.intValue == 1,
              let account = object["account"]?.stringValue, let workspace = object["workspace"]?.stringValue,
              let document = object["document"]?.stringValue, let file = object["file"],
              case .number(let time)? = object["updatedAt"], let seconds = time.doubleValue else { throw damaged }
        var base: NoteSnapshot?
        if let version = object["baseVersion"]?.stringValue, let json = object["base"] {
            base = NoteSnapshot(file: try NoteDocumentCodec.file(from: json), version: NoteVersion(rawValue: version))
        }
        return NoteDraft(key: NoteDocumentKey(scope: NoteScope(accountID: account, workspaceID: workspace), documentID: document),
                         base: base, file: try NoteDocumentCodec.file(from: file),
                         pendingOperationID: object["pending"]?.stringValue.map { NoteOperationID(rawValue: $0) },
                         updatedAt: Date(timeIntervalSinceReferenceDate: seconds),
                         pendingFile: try object["pendingFile"].map { try NoteDocumentCodec.file(from: $0) })
    }
}
