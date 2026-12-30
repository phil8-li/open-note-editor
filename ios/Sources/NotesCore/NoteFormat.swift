import Foundation
import Observation

// The plan JSON is the one of the web package.
public struct NoteFormatSource: Hashable, Codable, Sendable {
    public let id: String
    public let text: String
    public let kind: String
    public let level: Int?
    public init(id: String, text: String, kind: String, level: Int?) {
        self.id = id
        self.text = text
        self.kind = kind
        self.level = level
    }
}

public struct NoteFormatSegment: Hashable, Codable, Sendable {
    public let text: String
    /// paragraph, heading, bulletListItem, numberedListItem
    public let kind: String
    /// 2 or 3, only for a heading.
    public let level: Int?
    public let headingBefore: String?
    public init(text: String, kind: String, level: Int?, headingBefore: String?) {
        self.text = text
        self.kind = kind
        self.level = level
        self.headingBefore = headingBefore
    }
}

public struct NoteFormatPlan: Hashable, Codable, Sendable {
    public struct Block: Hashable, Codable, Sendable {
        public let id: String
        public let segments: [NoteFormatSegment]
        public init(id: String, segments: [NoteFormatSegment]) {
            self.id = id
            self.segments = segments
        }
    }
    public let blocks: [Block]
    public init(blocks: [Block]) { self.blocks = blocks }
}

/// `wholeDocument` is announced to the person.
public enum NoteFormatExtent: Hashable, Sendable { case selection, wholeDocument }

public struct NoteFormatRequest: Hashable, Sendable {
    public let key: NoteDocumentKey
    public let baseVersion: NoteVersion
    public let revision: UInt64
    public let generation: UInt64
    public let extent: NoteFormatExtent
    public let selection: NoteSelection?
    public let sources: [NoteFormatSource]
    public init(key: NoteDocumentKey, baseVersion: NoteVersion, revision: UInt64, generation: UInt64, extent: NoteFormatExtent,
                selection: NoteSelection?, sources: [NoteFormatSource]) {
        self.key = key
        self.baseVersion = baseVersion
        self.revision = revision
        self.generation = generation
        self.extent = extent
        self.selection = selection
        self.sources = sources
    }
    public var blockIDs: [String] { sources.map(\.id) }
}

public struct NoteFormatHunk: Identifiable, Equatable, Sendable {
    public enum Decision: Hashable, Sendable { case pending, accepted, rejected }
    public let id: String
    public let before: NoteBlock
    /// The first piece of the old text keeps `before.id`, and later pieces have new ids. A new heading has no id until it is applied.
    public let after: [NoteBlock]
    public var decision: Decision
    public init(id: String, before: NoteBlock, after: [NoteBlock], decision: Decision = .pending) {
        self.id = id
        self.before = before
        self.after = after
        self.decision = decision
    }
}

public struct NoteFormatProposal: Equatable, Sendable {
    public let request: NoteFormatRequest
    public var hunks: [NoteFormatHunk]
    public init(request: NoteFormatRequest, hunks: [NoteFormatHunk]) {
        self.request = request
        self.hunks = hunks
    }
}

public enum NoteFormatError: Error, Hashable, Sendable { case invalidPlan, stale, notPermitted, composing, nothingToFormat, protectedBlock }

public enum NoteFormatEngine {
    /// The same sentence as in the web package. Apps compare it.
    public static let staleMessage = "The note changed. Request a new format."
    static let kinds: Set<String> = ["paragraph", "heading", "bulletListItem", "numberedListItem"]
    static let maximumBlocks = 300
    static let maximumCharacters = 60_000
    static let maximumSegments = 600

    /// Whole blocks, also when only a part of one is selected. An empty selection means the whole note.
    public static func sources(in file: NoteFile, selection: NoteSelection?, protection: NoteBlockProtection = .init()) -> [NoteFormatSource] {
        var allowed: Set<ByteKey>?
        if let selection, !selection.isCollapsed {
            allowed = Set(NoteEditing.spans(of: selection, in: file).filter { $0.from < $0.to || $0.isWhole }.map { ByteKey($0.blockID) })
        }
        var result: [NoteFormatSource] = []
        collect(file.blocks, allowed, &result, protection)
        return result
    }

    /// Offline preview of existing paragraphs that could become level-two headings.
    /// Keep the next eligible source as context even when only the title is selected.
    public static func localHeadingCandidates(in file: NoteFile, selection: NoteSelection? = nil,
                                              protection: NoteBlockProtection = .init()) -> [NoteFormatSource] {
        let all = sources(in: file, selection: nil, protection: protection)
        let selected = selection.flatMap { selection in
            selection.isCollapsed ? nil : Set(sources(in: file, selection: selection, protection: protection).map { ByteKey($0.id) })
        }
        return localHeadingCandidates(in: all, selectedKeys: selected)
    }

    /// Source-level rule shared with TypeScript `localHeadingPlan`.
    /// `selected` preserves raw byte identity (distinguishing NFC/NFD ids); `nil` inspects all sources.
    static func localHeadingCandidates(in sources: [NoteFormatSource], selected: [String]? = nil) -> [NoteFormatSource] {
        localHeadingCandidates(in: sources, selectedKeys: selected.map { Set($0.map(ByteKey.init)) })
    }

    private static func localHeadingCandidates(in sources: [NoteFormatSource], selectedKeys: Set<ByteKey>?) -> [NoteFormatSource] {
        var seen = Set<ByteKey>()
        var result: [NoteFormatSource] = []
        for (index, source) in sources.enumerated() {
            let id = ByteKey(source.id)
            guard !source.id.isEmpty, seen.insert(id).inserted else { return [] }
            guard source.kind == "paragraph", selectedKeys?.contains(id) != false else { continue }
            let units = source.text.utf16
            var start = units.startIndex
            var end = units.endIndex
            while start < end, isJSWhitespace(units[start]) { units.formIndex(after: &start) }
            while end > start, isJSWhitespace(units[units.index(before: end)]) { units.formIndex(before: &end) }
            let trimmed = units[start..<end]
            let count = trimmed.count
            guard let last = trimmed.last, count <= 64, !trimmed.contains(where: isHeadingLineBreak) else { continue }
            if isHeadingColon(last) || (count <= 32 && !isHeadingSentenceEnd(last)
                && index + 1 < sources.count && sources[index + 1].text.utf16.count > count * 2) {
                result.append(source)
            }
        }
        return result
    }

    /// Exact ECMAScript `String.prototype.trim` whitespace and line terminator set (excludes U+0085 and U+200B, includes U+FEFF).
    private static func isJSWhitespace(_ unit: UInt16) -> Bool {
        switch unit {
        case 0x0009...0x000D, 0x0020, 0x00A0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
            true
        default:
            false
        }
    }

    /// Matches `/[\r\n\v\f\u0085\u2028\u2029]/u` on UTF-16 code units.
    private static func isHeadingLineBreak(_ unit: UInt16) -> Bool {
        switch unit {
        case 0x000A...0x000D, 0x0085, 0x2028, 0x2029: true
        default: false
        }
    }

    /// Matches `/[:：]$/u` on the final UTF-16 code unit (avoids grapheme clustering such as U+0600 + `:`).
    private static func isHeadingColon(_ unit: UInt16) -> Bool {
        unit == 0x003A || unit == 0xFF1A
    }

    /// Matches `/[.!?。！？;；,，]$/u` on the final UTF-16 code unit (avoids canonical equivalence such as U+037E with `;`).
    private static func isHeadingSentenceEnd(_ unit: UInt16) -> Bool {
        switch unit {
        case 0x002E, 0x0021, 0x003F, 0x3002, 0xFF01, 0xFF1F, 0x003B, 0xFF1B, 0x002C, 0xFF0C: true
        default: false
        }
    }

    private static func collect(_ blocks: [NoteBlock], _ allowed: Set<ByteKey>?, _ result: inout [NoteFormatSource], _ protection: NoteBlockProtection = .init()) {
        for block in blocks {
            if protection.protects(block) { continue }
            guard kinds.contains(block.type), block.access == .text else {
                // A list inside a quote is formatted, and the blocks below a list item stay as they are.
                if block.hasChildren, block.access == .text, !kinds.contains(block.type) { collect(block.children, allowed, &result, protection) }
                continue
            }
            // Splitting a parent would move its protected descendants to a new block.
            if block.hasChildren, protection.firstProtected(in: block.children) != nil { continue }
            guard block.props["isToggleable"]?.boolValue != true, let id = block.id, let text = block.plainText,
                  allowed?.contains(ByteKey(id)) ?? true,
                  text.contains(where: { !$0.isWhitespace && String($0) != NoteInlineText.object }) else { continue }
            result.append(NoteFormatSource(id: id, text: text, kind: block.type,
                                           level: block.type == "heading" ? block.props["level"]?.intValue ?? 1 : nil))
        }
    }

    static func isTooLong(_ sources: [NoteFormatSource]) -> Bool {
        sources.count > maximumBlocks || sources.reduce(0) { $0 + $1.text.utf16.count } > maximumCharacters
    }

    /// The rules of `readNoteFormatPlan`: the same ids and order, segment texts that join to the exact text, cuts between characters.
    static func check(_ plan: NoteFormatPlan, _ sources: [NoteFormatSource]) throws {
        let invalid = NoteFormatError.invalidPlan
        guard !sources.isEmpty, !isTooLong(sources), plan.blocks.count == sources.count else { throw invalid }
        var count = 0
        var hasSection = false
        for (block, source) in zip(plan.blocks, sources) {
            guard sameBytes(block.id, source.id), !block.segments.isEmpty else { throw invalid }
            var joined = "", cuts: [Int] = []
            for segment in block.segments {
                count += 1
                guard count <= maximumSegments, !segment.text.isEmpty, kinds.contains(segment.kind) else { throw invalid }
                if segment.kind == "heading" {
                    guard segment.level == 2 || segment.level == 3 else { throw invalid }
                } else if segment.level != nil { throw invalid }
                if let heading = segment.headingBefore {
                    guard heading.contains(where: { !$0.isWhitespace }), heading.utf16.count <= 100,
                          !heading.unicodeScalars.contains(where: { $0 == "\r" || $0 == "\n" || $0 == "\u{FFFC}" }) else { throw invalid }
                }
                if segment.headingBefore != nil || (segment.kind == "heading" && segment.level == 2) { hasSection = true }
                // A level 3 needs a section above it.
                if segment.kind == "heading", segment.level == 3, !hasSection { throw invalid }
                joined += segment.text
                cuts.append(joined.utf16.count)
            }
            guard sameBytes(joined, source.text) else { throw invalid }
            for cut in cuts.dropLast() where !NoteTextBoundary.isBoundary(cut, in: source.text) { throw invalid }
            if source.kind.hasSuffix("ListItem") {
                guard block.segments.count == 1, block.segments[0].kind == source.kind else { throw invalid }
            }
        }
    }

    public static func proposal(for request: NoteFormatRequest, plan: NoteFormatPlan, file: NoteFile) throws -> NoteFormatProposal {
        let allowed = Set(request.blockIDs.map(ByteKey.init))
        var current: [NoteFormatSource] = []
        collect(file.blocks, allowed, &current)
        guard current.count == request.sources.count, zip(current, request.sources).allSatisfy({
            sameBytes($0.id, $1.id) && sameBytes($0.text, $1.text) && $0.kind == $1.kind && $0.level == $1.level
        }) else { throw NoteFormatError.stale }
        try check(plan, request.sources)

        var hunks: [NoteFormatHunk] = []
        for (item, source) in zip(plan.blocks, request.sources) {
            guard let block = file.block(id: source.id) else { throw NoteFormatError.stale }
            let after = split(block, item.segments)
            if after.count == 1, after[0] == block { continue }
            hunks.append(NoteFormatHunk(id: source.id, before: block, after: after))
        }
        if hunks.isEmpty { throw NoteFormatError.nothingToFormat }
        return NoteFormatProposal(request: request, hunks: hunks)
    }

    /// Cuts the native inline items, so links, marks and protected items survive.
    private static func split(_ block: NoteBlock, _ segments: [NoteFormatSegment]) -> [NoteBlock] {
        let items = block.inlineItems ?? []
        var result: [NoteBlock] = []
        var offset = 0
        for (index, segment) in segments.enumerated() {
            if let heading = segment.headingBefore {
                result.append(NoteBlock(newID: nil, type: "heading", props: NoteJSONObject([("level", .number(NoteJSONNumber(2)))]),
                                        content: .inline([.text(heading)])))
            }
            var props = block.props
            props = NoteBlockType.props(props, from: block.type, to: segment.kind)
            if segment.kind == "heading", block.type != "heading" || props["level"]?.intValue != segment.level {
                props["level"] = .number(NoteJSONNumber(segment.level ?? 2))
            }
            let end = offset + segment.text.utf16.count
            var piece: NoteBlock
            if index == 0 {
                piece = block
                if piece.type != segment.kind, case .object(var object) = piece.json {
                    object["type"] = .string(segment.kind)
                    piece.json = .object(object)
                }
                if props != block.props { piece.props = props }
            } else {
                // An id of its own, so that a new heading can go in front of it.
                piece = NoteBlock(id: "format-" + UUID().uuidString.lowercased(), type: segment.kind, props: props, content: .inline([]))
            }
            if segments.count > 1 {
                piece.setInlineItems(NoteInlineText.slice(items, offset, end))
                // Nested blocks stay with the last piece of their parent.
                if block.hasChildren || index > 0 { piece.children = index == segments.count - 1 ? block.children : [] }
            }
            result.append(piece)
            offset = end
        }
        return result
    }

    public static func operations(accepting proposal: NoteFormatProposal) -> [NoteOperation] {
        proposal.hunks.filter { $0.decision == .accepted }.flatMap { hunk -> [NoteOperation] in
            // First only the pieces of the old text, so that each comment can follow its exact words. A new heading can
            // have the same words as the text below it.
            let pieces = hunk.after.filter { $0.id != nil }
            var result: [NoteOperation] = pieces.count == 1 && pieces[0] == hunk.before ? [] : [.replace(id: hunk.id, blocks: pieces)]
            var headings: [NoteBlock] = []
            for block in hunk.after {
                guard let id = block.id else { headings.append(block); continue }
                if !headings.isEmpty { result.append(.insert(place: .before(id), blocks: headings)) }
                headings = []
            }
            return result
        }
    }
}

/// Composition settled, permission asked, plan received, reviewed, applied as one undo step.
@MainActor @Observable public final class NoteFormatModel {
    public enum Phase: Equatable {
        case idle, waitingForComposition, authorizing, requesting
        case reviewing(NoteFormatProposal)
        case failed(NoteFormatError)
        case declined
    }
    public private(set) var phase: Phase = .idle
    /// Set with `.failed` when the service did not answer. The note itself is fine then.
    public private(set) var serviceFailure: NoteFailure?
    /// What was sent, for the notice about its extent.
    public private(set) var currentRequest: NoteFormatRequest?

    @ObservationIgnored let session: NoteDocumentSession
    @ObservationIgnored private let host: any NotesHost
    @ObservationIgnored private var generation: UInt64 = 0
    @ObservationIgnored private var task: Task<Void, Never>?
    public private(set) var isConfirming = false

    public init(session: NoteDocumentSession, host: any NotesHost) {
        self.session = session
        self.host = host
    }

    public var isBusy: Bool {
        switch phase {
        case .waitingForComposition, .authorizing, .requesting: true
        default: false
        }
    }

    /// The note is not the one that was sent any more.
    public var isStale: Bool { currentRequest.map { !isCurrent($0) } ?? false }

    private func isCurrent(_ request: NoteFormatRequest) -> Bool {
        !session.isClosed && session.version == request.baseVersion && session.revision == request.revision && generation == request.generation
    }

    private func fail(_ error: NoteFormatError, service: NoteFailure? = nil) {
        serviceFailure = service
        phase = .failed(error)
    }

    public func request() {
        generation += 1
        task?.cancel()
        serviceFailure = nil
        currentRequest = nil
        guard session.isEditable, session.capabilities.contains(.format) else { fail(.notPermitted); return }
        phase = .waitingForComposition
        let mine = generation
        session.composition.whenSettled { [weak self] in
            guard let self, self.generation == mine, self.phase == .waitingForComposition else { return }
            self.start(mine)
        }
    }

    private func start(_ generation: UInt64) {
        guard session.isEditable, let version = session.version else { fail(.stale); return }
        let selection = session.selection.flatMap { $0.isCollapsed ? nil : $0 }
        let protection = session.blockProtection
        let sources = NoteFormatEngine.sources(in: session.file, selection: selection, protection: protection)
        guard !sources.isEmpty else { fail(.nothingToFormat); return }
        guard !NoteFormatEngine.isTooLong(sources) else { fail(.invalidPlan); return }
        let request = NoteFormatRequest(key: session.key, baseVersion: version, revision: session.revision, generation: generation,
                                        extent: selection == nil ? .wholeDocument : .selection, selection: selection, sources: sources)
        currentRequest = request
        phase = .authorizing
        let host = host
        task = Task { [weak self] in
            do {
                let isAllowed = try await host.authorizeFormat(request)
                guard let self, self.generation == request.generation else { return }
                guard isAllowed else { self.phase = .declined; return }
                guard self.isCurrent(request) else { self.fail(.stale); return }
                self.phase = .requesting
                let plan = try await host.formatPlan(for: request)
                guard self.generation == request.generation else { return }
                guard self.isCurrent(request) else { self.fail(.stale); return }
                var proposal = try NoteFormatEngine.proposal(for: request, plan: plan, file: self.session.file)
                // A policy change does not advance the document revision.
                if protection != self.session.blockProtection {
                    let current = NoteFormatEngine.sources(in: self.session.file, selection: selection, protection: self.session.blockProtection)
                    let allowed = Set(current.map { ByteKey($0.id) })
                    proposal.hunks.removeAll { !allowed.contains(ByteKey($0.id)) }
                    guard !proposal.hunks.isEmpty else { self.fail(.protectedBlock); return }
                }
                self.phase = .reviewing(proposal)
            } catch {
                guard let self, self.generation == request.generation else { return }
                if let error = error as? NoteFormatError { self.fail(error); return }
                switch NoteFailure.from(error) {
                case .permissionDenied: self.fail(.notPermitted)
                case .stale: self.fail(.stale)
                case let failure: self.fail(.invalidPlan, service: failure)
                }
            }
        }
    }

    public func decide(_ decision: NoteFormatHunk.Decision, hunkID: String) {
        guard case .reviewing(var proposal) = phase, let index = proposal.hunks.firstIndex(where: { sameBytes($0.id, hunkID) }) else { return }
        proposal.hunks[index].decision = decision
        phase = .reviewing(proposal)
    }

    public func decideAll(_ decision: NoteFormatHunk.Decision) {
        guard case .reviewing(var proposal) = phase else { return }
        for index in proposal.hunks.indices { proposal.hunks[index].decision = decision }
        phase = .reviewing(proposal)
    }

    /// Checks version, revision and rights again, then one `session.apply`, which is one undo step.
    /// Throws `CancellationError` when the person canceled or tapped twice.
    public func confirm() async throws {
        guard case .reviewing(let proposal) = phase else { throw NoteFormatError.stale }
        guard !isConfirming else { throw CancellationError() }
        isConfirming = true
        defer { isConfirming = false }
        let mine = generation
        func check() throws {
            guard !session.composition.isComposing else { throw NoteFormatError.composing }
            guard isCurrent(proposal.request) else { fail(.stale); throw NoteFormatError.stale }
        }
        try check()
        let granted: NotesCapabilities
        do {
            granted = try await host.capabilities(for: .note(id: session.key.documentID), in: session.key.scope)
        } catch {
            guard mine == generation else { throw CancellationError() }
            // The proposal stays open, and the note is not changed without a permission.
            if NoteFailure.from(error) == .permissionDenied { fail(.notPermitted) } else { serviceFailure = .from(error) }
            throw NoteFormatError.notPermitted
        }
        guard mine == generation, case .reviewing(let latest) = phase, latest == proposal else { throw CancellationError() }
        try check()
        guard granted.contains([.edit, .format]) else { fail(.notPermitted); throw NoteFormatError.notPermitted }
        let operations = NoteFormatEngine.operations(accepting: proposal)
        guard !operations.isEmpty else { throw NoteFormatError.nothingToFormat }
        do { try session.apply(operations) } catch {
            let reason: NoteFormatError = (error as? NoteOperationError)?.code == .protectedBlock ? .protectedBlock : .stale
            fail(reason)
            throw reason
        }
        serviceFailure = nil
        currentRequest = nil
        phase = .idle
    }

    /// Late answers are dropped. The note does not change.
    public func cancel() {
        generation += 1
        task?.cancel()
        task = nil
        currentRequest = nil
        serviceFailure = nil
        phase = .idle
    }
}

public struct NoteDictationDraft: Identifiable, Equatable, Sendable {
    public let id: UUID
    public let key: NoteDocumentKey
    /// What was heard. Never overwritten.
    public let rawTranscript: String
    public var editedText: String
    public var insertion: NoteSelection?
    public init(id: UUID, key: NoteDocumentKey, rawTranscript: String, editedText: String, insertion: NoteSelection? = nil) {
        self.id = id
        self.key = key
        self.rawTranscript = rawTranscript
        self.editedText = editedText
        self.insertion = insertion
    }
}
