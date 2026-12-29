import Foundation

// MARK: - Identity

public struct NoteScope: Hashable, Codable, Sendable {
    public let accountID: String
    public let workspaceID: String
    public init(accountID: String, workspaceID: String) {
        self.accountID = accountID
        self.workspaceID = workspaceID
    }
    // Ids are bytes. Swift's own `==` would join two accounts whose names are only encoded differently.
    public static func == (a: Self, b: Self) -> Bool { sameBytes(a.accountID, b.accountID) && sameBytes(a.workspaceID, b.workspaceID) }
    public func hash(into hasher: inout Hasher) {
        hasher.combine(bytesOf: accountID)
        hasher.combine(bytesOf: workspaceID)
    }
}

public struct NoteDocumentKey: Hashable, Codable, Sendable {
    public let scope: NoteScope
    public let documentID: String
    public init(scope: NoteScope, documentID: String) {
        self.scope = scope
        self.documentID = documentID
    }
    public static func == (a: Self, b: Self) -> Bool { a.scope == b.scope && sameBytes(a.documentID, b.documentID) }
    public func hash(into hasher: inout Hasher) {
        hasher.combine(scope)
        hasher.combine(bytesOf: documentID)
    }
}

/// Opaque. Two versions are equal or not, and no version is newer than another one.
public struct NoteVersion: Hashable, Codable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static func == (a: Self, b: Self) -> Bool { sameBytes(a.rawValue, b.rawValue) }
    public func hash(into hasher: inout Hasher) { hasher.combine(bytesOf: rawValue) }
}

/// 1...180 UTF-16 units.
public struct NoteOperationID: Hashable, Codable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static func == (a: Self, b: Self) -> Bool { sameBytes(a.rawValue, b.rawValue) }
    public func hash(into hasher: inout Hasher) { hasher.combine(bytesOf: rawValue) }
    public static func make() -> NoteOperationID { .init(rawValue: UUID().uuidString.lowercased()) }
    var isValid: Bool { (1...180).contains(rawValue.utf16.count) }
}

public struct NoteOperationContext: Hashable, Codable, Sendable {
    public let scope: NoteScope
    public let documentID: String
    public let baseVersion: NoteVersion
    public let operationID: NoteOperationID
    public init(scope: NoteScope, documentID: String, baseVersion: NoteVersion, operationID: NoteOperationID) {
        self.scope = scope
        self.documentID = documentID
        self.baseVersion = baseVersion
        self.operationID = operationID
    }
    public var key: NoteDocumentKey { .init(scope: scope, documentID: documentID) }
    public static func == (a: Self, b: Self) -> Bool { a.key == b.key && a.baseVersion == b.baseVersion && a.operationID == b.operationID }
    public func hash(into hasher: inout Hasher) {
        hasher.combine(key)
        hasher.combine(baseVersion)
        hasher.combine(operationID)
    }
}

// MARK: - Operations

public enum NotePlace: Hashable, Sendable { case before(String), after(String), inside(String), start, end }

/// The same six operations and JSON as in the web engine.
public enum NoteOperation: Equatable, Sendable {
    case insert(place: NotePlace, blocks: [NoteBlock])
    /// To change marks, send the same id and the children of the block, or the nested items are lost.
    case replace(id: String, blocks: [NoteBlock])
    case update(id: String, blockType: String?, props: NoteJSONObject?)
    case replaceText(id: String, cell: NoteCellIndex?, from: Int, to: Int, expect: String, text: String)
    case remove(ids: [String])
    case move(ids: [String], place: NotePlace)

    public static func == (a: Self, b: Self) -> Bool { a.json == b.json }

    public init(json: NoteJSON) throws {
        let invalid = NoteOperationError(code: .invalidOperation, index: 0, blockID: nil)
        guard let object = json.objectValue, let type = object["type"]?.stringValue else { throw invalid }
        func only(_ keys: [String]) throws { if !object.hasOnly(["type"] + keys) { throw invalid } }
        func text(_ key: String) throws -> String {
            guard let value = object[key]?.stringValue else { throw invalid }
            return value
        }
        func ids() throws -> [String] {
            guard let items = object["ids"]?.arrayValue else { throw invalid }
            return try items.map { if let id = $0.stringValue { return id } else { throw invalid } }
        }
        func blocks() throws -> [NoteBlock] {
            guard let items = object["blocks"]?.arrayValue else { throw invalid }
            return items.map { NoteBlock(json: $0) }
        }
        func place() throws -> NotePlace {
            guard let place = object["place"]?.objectValue, place.count == 1, let value = place[place.keys[0]]?.stringValue else { throw invalid }
            switch (place.keys[0], value) {
            case ("before", let id): return .before(id)
            case ("after", let id): return .after(id)
            case ("inside", let id): return .inside(id)
            case ("at", "start"): return .start
            case ("at", "end"): return .end
            default: throw invalid
            }
        }
        switch type {
        case "insert":
            try only(["place", "blocks"])
            self = .insert(place: try place(), blocks: try blocks())
        case "replace":
            try only(["id", "blocks"])
            self = .replace(id: try text("id"), blocks: try blocks())
        case "update":
            try only(["id", "blockType", "props"])
            if object["blockType"] != nil { _ = try text("blockType") }
            if object["props"] != nil, object["props"]?.objectValue == nil { throw invalid }
            self = .update(id: try text("id"), blockType: object["blockType"]?.stringValue, props: object["props"]?.objectValue)
        case "replaceText":
            try only(["id", "cell", "from", "to", "expect", "text"])
            var cell: NoteCellIndex?
            if let value = object["cell"] {
                guard let pair = value.arrayValue, pair.count == 2, let row = pair[0].intValue, let column = pair[1].intValue else { throw invalid }
                cell = NoteCellIndex(row: row, column: column)
            }
            guard let from = object["from"]?.intValue, let to = object["to"]?.intValue else { throw invalid }
            self = .replaceText(id: try text("id"), cell: cell, from: from, to: to, expect: try text("expect"), text: try text("text"))
        case "remove":
            try only(["ids"])
            self = .remove(ids: try ids())
        case "move":
            try only(["ids", "place"])
            self = .move(ids: try ids(), place: try place())
        default: throw invalid
        }
    }

    public var json: NoteJSON {
        func number(_ value: Int) -> NoteJSON { .number(NoteJSONNumber(value)) }
        func list(_ ids: [String]) -> NoteJSON { .array(ids.map { .string($0) }) }
        func list(_ blocks: [NoteBlock]) -> NoteJSON { .array(blocks.map(\.json)) }
        func object(_ place: NotePlace) -> NoteJSON {
            switch place {
            case .before(let id): return .object(.init([("before", .string(id))]))
            case .after(let id): return .object(.init([("after", .string(id))]))
            case .inside(let id): return .object(.init([("inside", .string(id))]))
            case .start: return .object(.init([("at", .string("start"))]))
            case .end: return .object(.init([("at", .string("end"))]))
            }
        }
        var pairs: [(String, NoteJSON)]
        switch self {
        case .insert(let place, let blocks): pairs = [("type", .string("insert")), ("place", object(place)), ("blocks", list(blocks))]
        case .replace(let id, let blocks): pairs = [("type", .string("replace")), ("id", .string(id)), ("blocks", list(blocks))]
        case .update(let id, let blockType, let props):
            pairs = [("type", .string("update")), ("id", .string(id))]
            if let blockType { pairs.append(("blockType", .string(blockType))) }
            if let props { pairs.append(("props", .object(props))) }
        case .replaceText(let id, let cell, let from, let to, let expect, let text):
            pairs = [("type", .string("replaceText")), ("id", .string(id))]
            if let cell { pairs.append(("cell", .array([number(cell.row), number(cell.column)]))) }
            pairs += [("from", number(from)), ("to", number(to)), ("expect", .string(expect)), ("text", .string(text))]
        case .remove(let ids): pairs = [("type", .string("remove")), ("ids", list(ids))]
        case .move(let ids, let place): pairs = [("type", .string("move")), ("ids", list(ids)), ("place", object(place))]
        }
        return .object(NoteJSONObject(pairs))
    }
}

/// A set of block ids, matched by their stored bytes. Read-only blocks are always protected.
/// Protection extends to every descendant. It is local to the editor and never written into a note.
public struct NoteBlockProtection: Equatable, Sendable {
    private let ids: Set<ByteKey>

    public init(ids: some Sequence<String> = []) { self.ids = Set(ids.map(ByteKey.init)) }

    func protects(_ block: NoteBlock) -> Bool {
        if !ids.isEmpty, let id = block.id, ids.contains(ByteKey(id)) { return true }
        return block.access == .readOnly
    }

    func firstProtected(in blocks: [NoteBlock]) -> NoteBlock? {
        for block in blocks {
            if protects(block) { return block }
            if block.hasChildren, let child = firstProtected(in: block.children) { return child }
        }
        return nil
    }
}

public struct NoteOperationError: Error, Equatable, Sendable {
    public enum Code: String, Sendable {
        case invalidOperation = "invalid-operation"
        case blockMissing = "block-missing"
        case textChanged = "text-changed"
        case graphemeSplit = "grapheme-split"
        case tooLarge = "too-large"
        case protectedBlock = "protected-block"
        case schemaRejected = "schema-rejected"
    }
    public let code: Code
    public let index: Int
    public let blockID: String?
    public init(code: Code, index: Int, blockID: String?) {
        self.code = code
        self.index = index
        self.blockID = blockID
    }
}

// MARK: - Ledger

/// Remembers the newest operations: the same id twice is one change.
public struct NoteOperationLedger: Equatable, Sendable {
    public enum Verdict: Equatable, Sendable { case new, duplicate, payloadMismatch, documentMismatch }
    public static let defaultLimit = 10_000

    private struct Entry: Equatable, Sendable { let key: NoteDocumentKey; let digest: String }
    private let limit: Int
    private var entries: [NoteOperationID: Entry] = [:]
    private var order: [NoteOperationID] = []
    private var first = 0

    public init(limit: Int = defaultLimit) { self.limit = max(1, limit) }

    public func judge(_ context: NoteOperationContext, digest: String) -> Verdict {
        guard let entry = entries[context.operationID] else { return .new }
        if entry.key != context.key { return .documentMismatch }
        return entry.digest == digest ? .duplicate : .payloadMismatch
    }

    public mutating func record(_ context: NoteOperationContext, digest: String) {
        if entries[context.operationID] == nil { order.append(context.operationID) }
        entries[context.operationID] = Entry(key: context.key, digest: digest)
        while entries.count > limit {
            entries[order[first]] = nil
            first += 1
        }
        if first > 1_000, first * 2 > order.count {
            order.removeFirst(first)
            first = 0
        }
    }
}

// MARK: - Engine

public enum NoteOperationEngine {
    static let maximumOperations = 1_000
    static let maximumInsertedBlocks = 2_000
    static let maximumCharacters = 1_000_000

    public enum Result: Equatable, Sendable {
        case applied(NoteFile, touchedBlockIDs: [String])
        case unchanged
        case duplicate
        case refused(NoteOperationLedger.Verdict)
    }

    /// The digest of the web engine: 128 bits of SHA-256 over JSON with sorted keys.
    public static func digest(_ operations: [NoteOperation]) -> String {
        var out: [UInt8] = []
        canonical(.array(operations.map(\.json)), to: &out)
        return SHA256Digest.hex(out, words: 4)
    }

    private static func canonical(_ json: NoteJSON, to out: inout [UInt8]) {
        switch json {
        case .number(let number): out.append(contentsOf: script(number).utf8)
        case .array(let items):
            out.append(UInt8(ascii: "["))
            for (index, item) in items.enumerated() {
                if index > 0 { out.append(UInt8(ascii: ",")) }
                canonical(item, to: &out)
            }
            out.append(UInt8(ascii: "]"))
        case .object(let object):
            out.append(UInt8(ascii: "{"))
            let keys = object.keys.sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }
            for (index, key) in keys.enumerated() {
                if index > 0 { out.append(UInt8(ascii: ",")) }
                NoteJSON.write(key, to: &out)
                out.append(UInt8(ascii: ":"))
                canonical(object[key] ?? .null, to: &out)
            }
            out.append(UInt8(ascii: "}"))
        default: json.write(to: &out)
        }
    }

    /// `String(number)` of JavaScript.
    static func script(_ number: NoteJSONNumber) -> String {
        guard let value = number.doubleValue, value.isFinite else { return "null" }
        if value == 0 { return "0" }
        let parts = "\(abs(value))".lowercased().split(separator: "e")
        let mantissa = parts[0].split(separator: ".")
        var digits = String(mantissa[0]) + (mantissa.count > 1 ? String(mantissa[1]) : "")
        var point = mantissa[0].count + (parts.count > 1 ? Int(parts[1]) ?? 0 : 0)
        while digits.hasPrefix("0"), digits.count > 1 { digits.removeFirst(); point -= 1 }
        while digits.hasSuffix("0"), digits.count > 1 { digits.removeLast() }
        let count = digits.count
        let text: String
        if point >= count, point <= 21 {
            text = digits + String(repeating: "0", count: point - count)
        } else if point > 0, point <= 21 {
            text = digits.prefix(point) + "." + digits.dropFirst(point)
        } else if point > -6, point <= 0 {
            text = "0." + String(repeating: "0", count: -point) + digits
        } else {
            let exponent = point - 1
            text = digits.prefix(1) + (count > 1 ? "." + digits.dropFirst() : "") + "e" + (exponent < 0 ? "-" : "+") + String(abs(exponent))
        }
        return value < 0 ? "-" + text : text
    }

    /// All or nothing. New blocks without an id get "<operationID>/<n>", nested ones "<operationID>/n<n>".
    public static func apply(_ operations: [NoteOperation], to file: NoteFile, context: NoteOperationContext,
                             ledger: inout NoteOperationLedger, protection: NoteBlockProtection = .init()) throws -> Result {
        guard context.operationID.isValid else { throw NoteOperationError(code: .invalidOperation, index: -1, blockID: nil) }
        var steps: [Step] = []
        return try apply(operations, to: file, context: context, ledger: &ledger, steps: &steps, protection: protection)
    }

    /// One operation of a list, with the note right before and after it.
    struct Step: Sendable {
        let operation: NoteOperation
        let before: NoteFile
        let after: NoteFile
        /// Restoring the previous snapshot would remove a new protected root.
        let addsProtection: Bool
    }

    static func apply(_ operations: [NoteOperation], to file: NoteFile, context: NoteOperationContext,
                      ledger: inout NoteOperationLedger, steps: inout [Step], protection: NoteBlockProtection) throws -> Result {
        try validate(operations)
        let digest = digest(operations)
        switch ledger.judge(context, digest: digest) {
        case .new: break
        case .duplicate: return .duplicate
        case let verdict: return .refused(verdict)
        }
        if operations.isEmpty { return .unchanged }
        // A newer format can mean something else with the same keys.
        if file.isNewerThanReader { throw NoteOperationError(code: .schemaRejected, index: -1, blockID: nil) }
        let id = context.operationID.rawValue
        // Without a digest there is no proof that the payload was the same, but the change is there.
        if file.appliedOperations.contains(where: { sameBytes($0, id) }) || hasBlocks(of: id, in: file.blocks) { return .duplicate }

        var run = Run(operationID: id, blocks: file.blocks, protection: protection)
        for (index, operation) in operations.enumerated() {
            let before = run.blocks
            try run.apply(operation, index: index)
            steps.append(Step(operation: operation, before: NoteFile(envelope: file.envelope, blocks: before),
                              after: NoteFile(envelope: file.envelope, blocks: run.blocks), addsProtection: run.addsProtection))
        }
        guard run.changed else { return .unchanged }
        ledger.record(context, digest: digest)
        var next = file
        next.blocks = run.blocks
        next.recordApplied(context.operationID)
        return .applied(next, touchedBlockIDs: run.touched)
    }

    private static func hasBlocks(of operationID: String, in blocks: [NoteBlock]) -> Bool {
        let prefix = operationID + "/"
        return blocks.contains { block in
            if let id = block.storedID, id.utf8.count > prefix.utf8.count, id.utf8.starts(with: prefix.utf8) {
                var rest = id.utf8.dropFirst(prefix.utf8.count)
                if rest.first == UInt8(ascii: "n") { rest = rest.dropFirst() }
                if !rest.isEmpty, rest.allSatisfy({ (0x30...0x39).contains($0) }) { return true }
            }
            return block.hasChildren && hasBlocks(of: operationID, in: block.children)
        }
    }

    private static func isValidID(_ id: String) -> Bool { (1...200).contains(id.utf16.count) }

    private static func validate(_ operations: [NoteOperation]) throws {
        if operations.count > maximumOperations { throw NoteOperationError(code: .tooLarge, index: -1, blockID: nil) }
        var blocks = 0, characters = 0
        for (index, operation) in operations.enumerated() {
            func invalid(_ id: String? = nil) -> NoteOperationError { NoteOperationError(code: .invalidOperation, index: index, blockID: id) }
            func check(_ place: NotePlace) throws {
                switch place {
                case .before(let id), .after(let id), .inside(let id): if !isValidID(id) { throw invalid() }
                case .start, .end: break
                }
            }
            func count(_ list: [NoteBlock]) throws {
                if list.isEmpty { throw invalid() }
                var failed = false
                NoteTree.visit(list) { block, _ in
                    blocks += 1
                    if let id = block.object?["id"], !(id.stringValue.map(isValidID) ?? false) { failed = true }
                }
                if failed { throw invalid() }
                characters += size(.array(list.map(\.json)))
            }
            func check(_ ids: [String]) throws {
                if ids.isEmpty || !ids.allSatisfy(isValidID) { throw invalid() }
                characters += size(.array(ids.map { .string($0) }))
            }
            switch operation {
            case .insert(let place, let list): try check(place); try count(list)
            case .replace(let id, let list):
                if !isValidID(id) { throw invalid() }
                try count(list)
            case .update(let id, let type, let props):
                if !isValidID(id) || (type == nil && props == nil) || type?.isEmpty == true { throw invalid(id) }
                characters += size(operation.json)
            case .replaceText(let id, let cell, let from, let to, let expect, let text):
                if !isValidID(id) || from < 0 || to < from { throw invalid(id) }
                if let cell, cell.row < 0 || cell.column < 0 { throw invalid(id) }
                characters += expect.utf16.count + text.utf16.count
            case .remove(let ids): try check(ids)
            case .move(let ids, let place): try check(ids); try check(place)
            }
            if blocks > maximumInsertedBlocks || characters > maximumCharacters {
                throw NoteOperationError(code: .tooLarge, index: index, blockID: nil)
            }
        }
    }

    private static func size(_ json: NoteJSON) -> Int {
        switch json {
        case .null: return 4
        case .bool(let value): return value ? 4 : 5
        case .number(let value): return script(value).utf8.count
        case .string(let value): return value.utf16.count + 2
        case .array(let items): return items.reduce(2 + max(0, items.count - 1)) { $0 + size($1) }
        case .object(let object):
            var total = 2
            object.forEach { key, value in total += key.utf16.count + 4 + size(value) }
            return total
        }
    }

    // MARK: one run over a copy

    private struct Run {
        let operationID: String
        var blocks: [NoteBlock]
        var touched: [String] = []
        var changed = false
        private var seen: Set<ByteKey> = []
        private var topBase = 0
        private var nestedCount = 0

        private let protection: NoteBlockProtection
        private(set) var addsProtection = false

        init(operationID: String, blocks: [NoteBlock], protection: NoteBlockProtection) {
            self.protection = protection
            self.operationID = operationID
            self.blocks = blocks
        }

        private mutating func touch(_ id: String?) {
            if let id, seen.insert(ByteKey(id)).inserted { touched.append(id) }
        }

        private enum Target { case block, subtree, sibling }

        /// Check the path in the current working tree, including changes made earlier in the batch.
        /// Inserting beside a protected root is safe. Inserting beside one of its children is not.
        private func locate(_ id: String, _ index: Int, for target: Target = .block) throws -> [Int] {
            guard let path = NoteTree.path(of: id, in: blocks) else {
                throw NoteOperationError(code: .blockMissing, index: index, blockID: id)
            }
            var siblings = blocks
            for (depth, offset) in path.enumerated() {
                let block = siblings[offset]
                if depth == path.count - 1, target == .sibling { break }
                if protection.protects(block) {
                    throw NoteOperationError(code: .protectedBlock, index: index, blockID: block.id)
                }
                if depth < path.count - 1 { siblings = block.children }
                else if target == .subtree, let child = protection.firstProtected(in: block.children) {
                    throw NoteOperationError(code: .protectedBlock, index: index, blockID: child.id)
                }
            }
            return path
        }

        mutating func apply(_ operation: NoteOperation, index: Int) throws {
            addsProtection = false
            switch operation {
            case .insert(let place, let list): try insert(list, at: place, index)
            case .replace(let id, let list): try replace(id, with: list, index)
            case .update(let id, let type, let props): try update(id, type: type, props: props, index)
            case .replaceText(let id, let cell, let from, let to, let expect, let text):
                try replaceText(id, cell: cell, from, to, expect: expect, text: text, index)
            case .remove(let ids): try remove(ids, index)
            case .move(let ids, let place): try move(ids, to: place, index)
            }
        }

        // MARK: new blocks

        private mutating func prepare(_ list: [NoteBlock], firstID: String?, replacing old: NoteBlock?, _ index: Int) throws -> [NoteBlock] {
            let base = topBase
            topBase += list.count
            var ids: [String] = []
            let result = list.enumerated().map { offset, block in
                var block = block
                // A block of this note that has no id in the file, and is not the one that is edited, is not touched.
                if let id = block.temporary?.own, offset > 0 || !sameBytes(id, firstID) {
                    carry(id, &block, &ids)
                    return block
                }
                block.keepTemporaryID()
                assign(block.storedID ?? (offset == 0 ? firstID : nil) ?? "\(operationID)/\(base + offset)", to: &block, &ids)
                return block
            }
            var present: Set<ByteKey> = []
            for id in ids where !present.insert(ByteKey(id)).inserted {
                throw NoteOperationError(code: .invalidOperation, index: index, blockID: id)
            }
            var allowed: Set<ByteKey> = []
            if let old { NoteTree.visit([old]) { block, _ in if let id = block.id { allowed.insert(ByteKey(id)) } } }
            var clash: String?
            NoteTree.visit(blocks) { block, _ in
                if clash == nil, let id = block.id, present.contains(ByteKey(id)), !allowed.contains(ByteKey(id)) { clash = id }
            }
            if let clash { throw NoteOperationError(code: .invalidOperation, index: index, blockID: clash) }
            try refuseUnknown(result, index)
            return result
        }

        private mutating func assign(_ id: String, to block: inout NoteBlock, _ ids: inout [String]) {
            if block.object != nil {
                if block.storedID == nil { block.setID(id) }
                ids.append(id)
            }
            assignChildren(of: &block, &ids)
        }

        private mutating func carry(_ id: String, _ block: inout NoteBlock, _ ids: inout [String]) {
            ids.append(id)
            assignChildren(of: &block, &ids)
        }

        private mutating func assignChildren(of block: inout NoteBlock, _ ids: inout [String]) {
            guard block.hasChildren else { return }
            let old = block.children
            let next = old.map { child in
                var child = child
                if let id = child.temporary?.own { carry(id, &child, &ids); return child }
                var id = child.storedID
                if id == nil { id = "\(operationID)/n\(nestedCount)"; nestedCount += 1 }
                assign(id!, to: &child, &ids)
                return child
            }
            if next != old { block.children = next }
        }

        /// New content must be readable for the person. Content that the note has already can be repeated.
        private func refuseUnknown(_ list: [NoteBlock], _ index: Int) throws {
            var unknown: [(id: String?, json: NoteJSON)] = []
            Self.collectUnknown(list) { unknown.append(($0, $1)) }
            if unknown.isEmpty { return }
            var present: [NoteJSON] = []
            Self.collectUnknown(blocks) { present.append($1) }
            for item in unknown where !present.contains(item.json) {
                throw NoteOperationError(code: .schemaRejected, index: index, blockID: item.id)
            }
        }

        private static func collectUnknown(_ list: [NoteBlock], _ found: (String?, NoteJSON) -> Void) {
            NoteTree.visit(list) { block, _ in
                if block.access == .readOnly {
                    guard var object = block.object else { found(nil, block.json); return }
                    object["id"] = nil
                    object["children"] = nil
                    found(block.id, .object(object))
                    return
                }
                if let known = NoteBlockType.props(of: block.type) {
                    block.props.forEach { key, value in
                        if let kind = known[key], !NoteBlockType.isValid(value, for: kind) {
                            found(block.id, .array([.string(block.type), .string(key), value]))
                        }
                    }
                }
                func inspect(_ items: [NoteInline]) {
                    for item in items { if case .unknown = item.kind { found(block.id, item.json) } }
                }
                if let items = block.inlineItems { inspect(items) }
                if case .table(let table) = block.content {
                    for row in 0..<table.rowCount {
                        for column in 0..<table.columnCount(row: row) { inspect(table[NoteCellIndex(row: row, column: column)] ?? []) }
                    }
                }
            }
        }

        private mutating func place(_ list: [NoteBlock], at place: NotePlace, _ index: Int) throws {
            switch place {
            case .start: blocks.insert(contentsOf: list, at: 0)
            case .end: blocks.append(contentsOf: list)
            case .before(let id), .after(let id):
                let path = try locate(id, index, for: .sibling)
                var offset = path.last!
                if case .after = place { offset += 1 }
                NoteTree.updateSiblings(of: path[...], in: &blocks) { $0.insert(contentsOf: list, at: offset) }
            case .inside(let id):
                let path = try locate(id, index)
                guard NoteTree.block(at: path, in: blocks).canHoldChildren else { throw NoteOperationError(code: .schemaRejected, index: index, blockID: id) }
                NoteTree.update(at: path[...], in: &blocks) { $0.children += list }
            }
        }

        private mutating func insert(_ list: [NoteBlock], at place: NotePlace, _ index: Int) throws {
            let ready = try prepare(list, firstID: nil, replacing: nil, index)
            try self.place(ready, at: place, index)
            addsProtection = protection.firstProtected(in: ready) != nil
            ready.forEach { touch($0.id) }
            changed = true
        }

        private mutating func replace(_ id: String, with list: [NoteBlock], _ index: Int) throws {
            let path = try locate(id, index)
            let old = NoteTree.block(at: path, in: blocks)
            var ready = try prepare(list, firstID: id, replacing: old, index)
            if let child = protection.firstProtected(in: old.children) {
                // A mark change rewrites its parent. Keep the original children, including temporary ids.
                guard ready.count == 1, sameBytes(ready[0].id, old.id), ready[0].children == old.children else {
                    throw NoteOperationError(code: .protectedBlock, index: index, blockID: child.id)
                }
                ready[0].children = old.children
                addsProtection = protection.protects(ready[0])
            } else {
                addsProtection = protection.firstProtected(in: ready) != nil
            }
            ready.forEach { touch($0.id) }
            if ready.count == 1, ready[0] == old { return }
            NoteTree.updateSiblings(of: path[...], in: &blocks) { $0.replaceSubrange(path.last!...path.last!, with: ready) }
            changed = true
        }

        // MARK: changes of one block

        private mutating func update(_ id: String, type: String?, props: NoteJSONObject?, _ index: Int) throws {
            let path = try locate(id, index)
            let rejected = NoteOperationError(code: .schemaRejected, index: index, blockID: id)
            let old = NoteTree.block(at: path, in: blocks)
            var next = old
            var known = NoteBlockType.props(of: old.type)
            if let type, !sameBytes(type, old.type) {
                guard old.access == .text || old.access == .media, let kind = NoteBlockType.kind(of: type), kind != .table,
                      let target = NoteBlockType.props(of: type) else { throw rejected }
                let items = old.inlineItems ?? []
                if kind == NoteBlockType.Kind.none, NoteInlineText.length(items) > 0 { throw rejected }
                if kind == .plain, !NoteInlineText.isPlain(items) { throw rejected }
                var object = next.object!
                object["type"] = .string(type)
                if kind == NoteBlockType.Kind.none { object["content"] = nil }
                next.json = .object(object)
                let kept = NoteBlockType.props(next.props, from: old.type, to: type)
                if kept != next.props { next.props = kept }
                known = target
            }
            if let props, !props.isEmpty {
                var merged = next.props
                for key in props.keys {
                    let value = props[key]!
                    if let kind = known?[key], !NoteBlockType.isValid(value, for: kind) { throw rejected }
                    merged[key] = value
                }
                if merged != next.props { next.props = merged }
            }
            if next == old { return }
            next.keepTemporaryID()
            addsProtection = protection.protects(next)
            NoteTree.update(at: path[...], in: &blocks) { $0 = next }
            touch(id)
            changed = true
        }

        private mutating func replaceText(_ id: String, cell: NoteCellIndex?, _ from: Int, _ to: Int, expect: String, text: String, _ index: Int) throws {
            func failure(_ code: NoteOperationError.Code) -> NoteOperationError { .init(code: code, index: index, blockID: id) }
            let path = try locate(id, index)
            var block = NoteTree.block(at: path, in: blocks)
            let items: [NoteInline]
            if let cell {
                guard block.access == .table, case .table(let table) = block.content, let value = table[cell] else { throw failure(.schemaRejected) }
                items = value
            } else {
                guard let value = block.inlineItems else { throw failure(.schemaRejected) }
                items = value
            }
            let current = NoteInlineText.plain(items)
            guard to <= current.utf16.count else { throw failure(.textChanged) }
            guard NoteTextBoundary.isBoundary(from, in: current), NoteTextBoundary.isBoundary(to, in: current) else { throw failure(.graphemeSplit) }
            guard sameBytes(current.utf16Slice(from, to), expect) else { throw failure(.textChanged) }
            if sameBytes(expect, text) { return }
            let next = NoteInlineText.replacing(items, from, to, with: text)
            if let cell, case .table(var table) = block.content {
                table[cell] = next
                block.content = .table(table)
            } else {
                block.setInlineItems(next)
            }
            block.keepTemporaryID()
            addsProtection = protection.protects(block)
            NoteTree.update(at: path[...], in: &blocks) { $0 = block }
            touch(id)
            changed = true
        }

        // MARK: remove and move

        /// Document order, and only the topmost of nested targets.
        private func topmost(_ ids: [String], _ index: Int) throws -> [[Int]] {
            let paths = try ids.map { try locate($0, index, for: .subtree) }.sorted { $0.lexicographicallyPrecedes($1) }
            var result: [[Int]] = []
            for path in paths {
                if let last = result.last, path.starts(with: last) { continue }
                result.append(path)
            }
            return result
        }

        private mutating func take(_ paths: [[Int]]) -> [NoteBlock] {
            let taken = paths.map { NoteTree.block(at: $0, in: blocks) }
            for path in paths.reversed() { _ = NoteTree.updateSiblings(of: path[...], in: &blocks) { $0.remove(at: path.last!) } }
            return taken
        }

        private mutating func remove(_ ids: [String], _ index: Int) throws {
            let paths = try topmost(ids, index)
            if paths.filter({ $0.count == 1 }).count == blocks.count {
                blocks = [NoteBlock(id: "\(operationID)/\(topBase)", type: "paragraph")]
                addsProtection = protection.protects(blocks[0])
                topBase += 1
            } else {
                _ = take(paths)
            }
            changed = true
        }

        private mutating func move(_ ids: [String], to place: NotePlace, _ index: Int) throws {
            let paths = try topmost(ids, index)
            switch place {
            case .before(let id), .after(let id), .inside(let id):
                let anchor = try locate(id, index, for: .sibling)
                if let own = paths.first(where: { anchor.starts(with: $0) }) {
                    throw NoteOperationError(code: .invalidOperation, index: index, blockID: NoteTree.block(at: own, in: blocks).id)
                }
            case .start, .end:
                if paths.count == blocks.count, paths.allSatisfy({ $0.count == 1 }) { return }
            }
            let before = blocks
            let moved = take(paths)
            try self.place(moved, at: place, index)
            if blocks == before { return }
            moved.forEach { touch($0.id) }
            changed = true
        }
    }
}
