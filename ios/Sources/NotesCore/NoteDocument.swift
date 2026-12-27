import Foundation

public struct NoteDocumentError: Error, Equatable, Sendable {
    public enum Code: String, Sendable {
        case invalidNote = "invalid-note"
        case migrationMissing = "migration-missing"
        case migrationFailed = "migration-failed"
    }
    public let code: Code
    /// Never contains note text.
    public let message: String
    public init(code: Code, message: String) {
        self.code = code
        self.message = message
    }
}

// MARK: - Inline content

/// A view of `inline.styles`. Styles that this version does not know stay in `json`.
public struct NoteStyles: Equatable, Sendable {
    public var json: NoteJSONObject
    public enum Flag: String, CaseIterable, Sendable { case bold, italic, underline, strike, code }

    public init(json: NoteJSONObject = NoteJSONObject()) { self.json = json }

    /// Off removes the key, on writes `true`.
    public subscript(flag: Flag) -> Bool {
        get { json[flag.rawValue]?.boolValue == true }
        set { json[flag.rawValue] = newValue ? .bool(true) : nil }
    }
    /// Inline code has no other mark. Styles of another version stay.
    mutating func becomeCode() {
        for key in ["bold", "italic", "underline", "strike", "textColor", "backgroundColor"] { json[key] = nil }
        self[.code] = true
    }
    public var textColor: String? {
        get { json["textColor"]?.stringValue }
        set { json["textColor"] = newValue.map { .string($0) } }
    }
    public var backgroundColor: String? {
        get { json["backgroundColor"]?.stringValue }
        set { json["backgroundColor"] = newValue.map { .string($0) } }
    }
}

public struct NoteInline: Equatable, Sendable {
    /// The source of truth. A bare string is allowed.
    public var json: NoteJSON
    public init(json: NoteJSON) { self.json = json }

    public enum Kind: Equatable, Sendable {
        case text(String, NoteStyles)
        case link(href: String, content: [NoteInline])
        /// One U+FFFC in the text, read only.
        case unknown(type: String)

        public static func == (a: Self, b: Self) -> Bool {
            switch (a, b) {
            case (.text(let x, let s), .text(let y, let t)): return sameBytes(x, y) && s == t
            case (.link(let x, let c), .link(let y, let d)): return sameBytes(x, y) && c == d
            case (.unknown(let x), .unknown(let y)): return sameBytes(x, y)
            default: return false
            }
        }
    }

    /// The same items count as text here as in the web reader. Everything else is one protected character.
    public var kind: Kind {
        switch json {
        case .string(let text): return .text(text, NoteStyles())
        case .object(let object):
            let type = object["type"]?.stringValue ?? "unknown"
            if sameBytes(type, "text") { return Self.textKind(object) ?? .unknown(type: type) }
            if sameBytes(type, "link") { return Self.linkKind(object) ?? .unknown(type: type) }
            return .unknown(type: type)
        default: return .unknown(type: "unknown")
        }
    }

    private static func textKind(_ object: NoteJSONObject) -> Kind? {
        guard object.hasOnly(["type", "text", "styles"]), let text = object["text"]?.stringValue else { return nil }
        let styles: NoteJSONObject
        switch object["styles"] {
        case nil: styles = NoteJSONObject()
        case .object(let value)?: styles = value
        default: return nil
        }
        if text.isEmpty, !styles.isEmpty { return nil }
        return .text(text, NoteStyles(json: styles))
    }

    private static func linkKind(_ object: NoteJSONObject) -> Kind? {
        guard object.hasOnly(["type", "href", "content"]), let href = object["href"]?.stringValue else { return nil }
        switch object["content"] {
        case .string(let text)?:
            return text.isEmpty ? nil : .link(href: href, content: [NoteInline(json: .string(text))])
        case .array(let items)?:
            var length = 0
            let content = items.map { NoteInline(json: $0) }
            for item in content {
                guard case .text(let text, let styles) = item.kind, !styles[.code] else { return nil }
                if text.isEmpty, item.json.stringValue == nil { return nil }
                length += text.utf8.count
            }
            return length == 0 ? nil : .link(href: href, content: content)
        default: return nil
        }
    }

    public static func text(_ text: String, styles: NoteStyles? = nil) -> NoteInline {
        NoteInline(json: .object(NoteJSONObject([
            ("type", .string("text")), ("text", .string(text)), ("styles", .object(styles?.json ?? NoteJSONObject()))
        ])))
    }
    public static func link(href: String, content: [NoteInline]) -> NoteInline {
        NoteInline(json: .object(NoteJSONObject([
            ("type", .string("link")), ("href", .string(href)), ("content", .array(content.map(\.json)))
        ])))
    }
}

// MARK: - Tables

public struct NoteCellIndex: Hashable, Codable, Sendable {
    public var row: Int
    public var column: Int
    public init(row: Int, column: Int) {
        self.row = row
        self.column = column
    }
}

public struct NoteTableContent: Equatable, Sendable {
    public var json: NoteJSONObject
    public init(json: NoteJSONObject) { self.json = json }

    private var rows: [NoteJSON] { json["rows"]?.arrayValue ?? [] }
    private func cells(_ row: Int) -> [NoteJSON] {
        let rows = rows
        return rows.indices.contains(row) ? rows[row].objectValue?["cells"]?.arrayValue ?? [] : []
    }

    public var rowCount: Int { rows.count }
    public func columnCount(row: Int) -> Int { cells(row).count }

    /// A cell is a string, an inline array, or `{ type: "tableCell", content, props }`. A write keeps that form.
    public subscript(cell: NoteCellIndex) -> [NoteInline]? {
        get {
            let cells = cells(cell.row)
            guard cells.indices.contains(cell.column) else { return nil }
            switch cells[cell.column] {
            case .object(let object): return Self.read(object["content"])
            case let value: return Self.read(value)
            }
        }
        set {
            guard let newValue else { return }
            var rows = rows
            var cells = cells(cell.row)
            guard cells.indices.contains(cell.column), var row = rows[cell.row].objectValue else { return }
            switch cells[cell.column] {
            case .object(var object):
                object["content"] = Self.write(newValue, like: object["content"])
                cells[cell.column] = .object(object)
            case let old: cells[cell.column] = Self.write(newValue, like: old)
            }
            row["cells"] = .array(cells)
            rows[cell.row] = .object(row)
            json["rows"] = .array(rows)
        }
    }

    private static func read(_ value: NoteJSON?) -> [NoteInline]? {
        switch value {
        case nil: return []
        case .string(let text)?: return text.isEmpty ? [] : [NoteInline(json: .string(text))]
        case .array(let items)?: return items.map { NoteInline(json: $0) }
        default: return nil
        }
    }

    private static func write(_ inline: [NoteInline], like old: NoteJSON?) -> NoteJSON {
        if case .string? = old, let text = NoteInlineText.bare(inline) { return .string(text) }
        return .array(inline.map(\.json))
    }

    private static func isNumber(_ value: NoteJSON) -> Bool {
        if case .number(let number) = value { number.doubleValue?.isFinite == true } else { false }
    }

    /// The form that the web reader accepts. Another form is one unknown block there.
    var isReadable: Bool {
        guard json.hasOnly(["type", "columnWidths", "headerRows", "headerCols", "rows"]), !rows.isEmpty else { return false }
        if let widths = json["columnWidths"] {
            guard let list = widths.arrayValue, list.allSatisfy({ $0 == .null || Self.isNumber($0) }) else { return false }
        }
        if let count = json["headerRows"] { guard let count = count.intValue, (0...rows.count).contains(count) else { return false } }
        if let count = json["headerCols"] { guard let count = count.intValue, count >= 0 else { return false } }
        return rows.allSatisfy { row in
            guard let object = row.objectValue, object.hasOnly(["cells"]),
                  let cells = object["cells"]?.arrayValue, !cells.isEmpty else { return false }
            return cells.allSatisfy { cell in
                switch cell {
                case .string, .array: return true
                case .object(let object):
                    guard object["type"]?.stringValue == "tableCell", object.hasOnly(["type", "content", "props"]) else { return false }
                    if let props = object["props"] {
                        guard let props = props.objectValue, props.hasOnly(["colspan", "rowspan", "backgroundColor", "textColor", "textAlignment"]) else { return false }
                        for key in props.keys {
                            let value = props[key]!
                            if key == "colspan" || key == "rowspan" { guard let count = value.intValue, count >= 1 else { return false } }
                            else if value.stringValue == nil { return false }
                        }
                    }
                    return Self.read(object["content"]) != nil
                default: return false
                }
            }
        }
    }
}

// MARK: - Blocks

public enum NoteContent: Equatable, Sendable {
    case absent
    case string(String)
    case inline([NoteInline])
    case table(NoteTableContent)
    case opaque(NoteJSON)

    public static func == (a: Self, b: Self) -> Bool {
        switch (a, b) {
        case (.absent, .absent): return true
        case (.string(let x), .string(let y)): return sameBytes(x, y)
        case (.inline(let x), .inline(let y)): return x == y
        case (.table(let x), .table(let y)): return x == y
        case (.opaque(let x), .opaque(let y)): return x == y
        default: return false
        }
    }
}

public enum NoteBlockAccess: Hashable, Sendable { case text, table, media, readOnly }

/// Ids for blocks that have none in the file, or the id of a block before them. They are written only when such a block is edited.
final class NoteTemporaryIDs: Sendable {
    let own: String?
    let children: [NoteTemporaryIDs?]
    init?(own: String?, children: [NoteTemporaryIDs?]) {
        if own == nil, children.allSatisfy({ $0 == nil }) { return nil }
        self.own = own
        self.children = children
    }
}

public struct NoteBlock: Equatable, Sendable {
    /// The source of truth. Accessors write only the key they name.
    public var json: NoteJSON
    var temporary: NoteTemporaryIDs?

    public init(json: NoteJSON) {
        self.json = json
        temporary = nil
    }

    public init(id: String, type: String, props: NoteJSONObject = .init(), content: NoteContent = .inline([]), children: [NoteBlock] = []) {
        self.init(newID: id, type: type, props: props, content: content, children: children)
    }

    /// Without an id, the operation that inserts the block gives it one.
    public init(newID id: String?, type: String, props: NoteJSONObject = .init(), content: NoteContent = .inline([]), children: [NoteBlock] = []) {
        var object = NoteJSONObject()
        if let id { object["id"] = .string(id) }
        object["type"] = .string(type)
        object["props"] = .object(props)
        self.init(json: .object(object))
        self.content = content
        self.children = children
    }

    public static func == (a: Self, b: Self) -> Bool { a.json == b.json }

    var object: NoteJSONObject? { json.objectValue }

    var storedID: String? {
        guard let id = object?["id"]?.stringValue, !id.isEmpty else { return nil }
        return id
    }
    public var id: String? { temporary?.own ?? storedID }
    /// "unknown" when missing.
    public var type: String { object?["type"]?.stringValue ?? "unknown" }

    public var props: NoteJSONObject {
        get { object?["props"]?.objectValue ?? NoteJSONObject() }
        set { set("props", .object(newValue)) }
    }

    public var content: NoteContent {
        get {
            switch object?["content"] {
            case nil: return .absent
            case .string(let text)?: return .string(text)
            case .array(let items)?: return .inline(items.map { NoteInline(json: $0) })
            case .object(let object)?:
                if object["type"]?.stringValue == "tableContent", object["rows"]?.arrayValue != nil {
                    return .table(NoteTableContent(json: object))
                }
                return .opaque(.object(object))
            case let other?: return .opaque(other)
            }
        }
        set {
            switch newValue {
            case .absent: set("content", nil)
            case .string(let text): set("content", .string(text))
            case .inline(let items): set("content", .array(items.map(\.json)))
            case .table(let table): set("content", .object(table.json))
            case .opaque(let value): set("content", value)
            }
        }
    }

    var hasChildren: Bool { object?["children"]?.arrayValue?.isEmpty == false }

    public var children: [NoteBlock] {
        get {
            guard let items = object?["children"]?.arrayValue else { return [] }
            let ids = temporary?.children ?? []
            return items.enumerated().map { index, json in
                var block = NoteBlock(json: json)
                if index < ids.count { block.temporary = ids[index] }
                return block
            }
        }
        set {
            set("children", .array(newValue.map(\.json)))
            temporary = NoteTemporaryIDs(own: temporary?.own, children: newValue.map(\.temporary))
        }
    }

    private mutating func set(_ key: String, _ value: NoteJSON?) {
        guard var object else { return }
        object[key] = value
        json = .object(object)
    }

    mutating func setID(_ id: String) { set("id", .string(id)) }

    /// Called for a block that is edited, so that the id in the operation is the id in the file.
    mutating func keepTemporaryID() {
        guard object != nil, let id = temporary?.own else { return }
        setID(id)
        temporary = NoteTemporaryIDs(own: nil, children: temporary?.children ?? [])
    }

    /// With two blocks of the same id, an edit of the second one would change the first.
    mutating func addTemporaryIDs(_ seen: inout Set<ByteKey>) {
        let isUnique = storedID.map { seen.insert(ByteKey($0)).inserted } ?? false
        var nested: [NoteTemporaryIDs?] = []
        if hasChildren {
            for var child in children {
                child.addTemporaryIDs(&seen)
                nested.append(child.temporary)
            }
        }
        temporary = NoteTemporaryIDs(own: isUnique ? nil : "local-" + UUID().uuidString.lowercased(), children: nested)
    }

    /// False when there is no place for children, or when something else than a list is there.
    var canHoldChildren: Bool {
        guard let object else { return false }
        return Self.isAbsentOrNull(object["children"]) || object["children"]?.arrayValue != nil
    }

    public var access: NoteBlockAccess {
        guard let object, Self.isAbsentOrNull(object["props"]) || object["props"]?.objectValue != nil,
              Self.isAbsentOrNull(object["children"]) || object["children"]?.arrayValue != nil else { return .readOnly }
        switch NoteBlockType.kind(of: type) {
        case .inline?:
            switch content {
            case .absent, .string, .inline, .opaque(.null): return .text
            default: return .readOnly
            }
        case .plain?:
            switch content {
            case .absent, .string, .opaque(.null): return .text
            case .inline(let items): return NoteInlineText.isPlain(items) ? .text : .readOnly
            default: return .readOnly
            }
        case .table?:
            if case .table(let table) = content, table.isReadable { return .table }
            return .readOnly
        case .none?:
            switch content {
            case .absent, .opaque(.null), .string(""): return .media
            case .inline(let items) where items.isEmpty: return .media
            default: return .readOnly
            }
        case nil: return .readOnly
        }
    }

    private static func isAbsentOrNull(_ value: NoteJSON?) -> Bool { value == nil || value == .null }

    /// The inline items of a text block. Nil when the block has no text of its own.
    public var inlineItems: [NoteInline]? {
        guard access == .text else { return nil }
        switch content {
        case .string(let text): return text.isEmpty ? [] : [NoteInline(json: .string(text))]
        case .inline(let items): return items
        default: return []
        }
    }

    /// Writes text back in the form that the block had: a plain string stays a string when that is possible.
    mutating func setInlineItems(_ items: [NoteInline]) {
        if case .string = content, let text = NoteInlineText.bare(items) { content = .string(text) } else { content = .inline(items) }
    }

    /// The same text and UTF-16 offsets as in the web reader. Nil for a table, whose cells have the text, and for blocks without text.
    public var plainText: String? { inlineItems.map(NoteInlineText.plain) }
}

/// The block types and properties of the web schema.
enum NoteBlockType {
    enum Kind { case inline, plain, table, none }
    private static let common: [String: PropKind] = [
        "backgroundColor": .text, "textColor": .text, "textAlignment": .alignment, "textAlignOverride": .flag
    ]
    enum PropKind { case text, flag, number, alignment, level }

    static func kind(of type: String) -> Kind? {
        switch type {
        case "paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem", "quote": return .inline
        case "codeBlock": return .plain
        case "table": return .table
        case "image", "video", "audio", "file", "divider": return Kind.none
        default: return nil
        }
    }

    static func props(of type: String) -> [String: PropKind]? {
        var props = common
        switch type {
        case "paragraph", "bulletListItem", "toggleListItem": break
        case "heading": props["level"] = .level; props["isToggleable"] = .flag
        case "numberedListItem": props["start"] = .number
        case "checkListItem": props["checked"] = .flag
        case "quote": props = ["backgroundColor": .text, "textColor": .text]
        case "codeBlock": props = ["language": .text]
        case "table": props = ["textColor": .text]
        case "divider": props = [:]
        case "image", "video":
            props["textColor"] = nil
            for key in ["name", "url", "caption"] { props[key] = .text }
            props["showPreview"] = .flag
            props["previewWidth"] = .number
        case "audio", "file":
            props = ["backgroundColor": .text, "name": .text, "url": .text, "caption": .text]
            if type == "audio" { props["showPreview"] = .flag }
        default: return nil
        }
        return props
    }

    static func isValid(_ value: NoteJSON, for kind: PropKind) -> Bool {
        switch kind {
        case .text: return value.stringValue != nil
        case .flag: return value.boolValue != nil
        case .number: if case .number(let number) = value { return number.doubleValue?.isFinite == true } else { return false }
        case .alignment: return ["left", "center", "right", "justify"].contains(value.stringValue ?? "")
        case .level: return value.intValue.map { (1...6).contains($0) } ?? false
        }
    }

    /// Drops what only the old type knows. Properties that neither type knows are kept.
    static func props(_ old: NoteJSONObject, from: String, to: String) -> NoteJSONObject {
        guard from != to, let known = props(of: from), let target = props(of: to) else { return old }
        var result = old
        for key in old.keys where known[key] != nil && target[key] == nil { result[key] = nil }
        return result
    }

    static let listItems: Set<String> = ["bulletListItem", "numberedListItem", "checkListItem", "toggleListItem"]
}

// MARK: - File

public struct NoteFile: Equatable, Sendable {
    public enum Envelope: Equatable, Sendable {
        /// A NoteFile with every extra key. The value of "blocks" is replaced on encode.
        case file(NoteJSONObject)
        case blockArray
    }
    public var envelope: Envelope
    public var blocks: [NoteBlock]

    public init(envelope: Envelope, blocks: [NoteBlock]) {
        self.envelope = envelope
        self.blocks = blocks
    }

    /// A new note in the current format.
    public static func new(title: String? = nil, blocks: [NoteBlock] = []) -> NoteFile {
        var object = NoteJSONObject([
            ("format", .string(NoteDocumentCodec.format)),
            ("schemaVersion", .number(NoteJSONNumber(NoteDocumentCodec.schemaVersion))),
            ("blocks", .array([]))
        ])
        if let title { object["title"] = .string(title) }
        return NoteFile(envelope: .file(object), blocks: blocks)
    }

    private var fields: NoteJSONObject? { if case .file(let object) = envelope { object } else { nil } }

    /// 1 for a bare block array.
    public var schemaVersion: Int { fields?["schemaVersion"]?.intValue ?? 1 }
    /// Such a note opens read only.
    public var isNewerThanReader: Bool { schemaVersion > NoteDocumentCodec.schemaVersion }
    public var appliedOperations: [String] { fields?["appliedOperations"]?.arrayValue?.compactMap(\.stringValue) ?? [] }

    /// The extra key "title" of a NoteFile. The web reader keeps it. A bare block array has no place for it.
    public var title: String? {
        get { fields?["title"]?.stringValue }
        set {
            guard canStoreTitle, var object = fields else { return }
            object["title"] = newValue.map { .string($0) }
            envelope = .file(object)
        }
    }
    /// False for a bare block array, and when another app keeps something else than text under "title".
    public var canStoreTitle: Bool {
        guard let fields else { return false }
        return fields["title"] == nil || fields["title"]?.stringValue != nil
    }

    /// Appends one id. `operationLedger` is never changed: a wrong digest there would refuse a valid retry in the web engine.
    mutating func recordApplied(_ id: NoteOperationID, limit: Int = NoteOperationLedger.defaultLimit) {
        guard var object = fields else { return }
        var ids = object["appliedOperations"]?.arrayValue ?? []
        if ids.contains(where: { $0 == .string(id.rawValue) }) { return }
        ids.append(.string(id.rawValue))
        if ids.count > limit { ids.removeFirst(ids.count - limit) }
        object["appliedOperations"] = .array(ids)
        envelope = .file(object)
    }

    /// Depth first, children included. Nil when absent.
    public func block(id: String) -> NoteBlock? {
        NoteTree.path(of: id, in: blocks).map { NoteTree.block(at: $0, in: blocks) }
    }
}

/// Positions in the tree of blocks.
enum NoteTree {
    static func path(of id: String, in blocks: [NoteBlock]) -> [Int]? {
        for (index, block) in blocks.enumerated() {
            if let own = block.id, sameBytes(own, id) { return [index] }
            if block.hasChildren, let rest = path(of: id, in: block.children) { return [index] + rest }
        }
        return nil
    }

    static func block(at path: [Int], in blocks: [NoteBlock]) -> NoteBlock {
        path.dropFirst().reduce(blocks[path[0]]) { $0.children[$1] }
    }

    static func update<T>(at path: ArraySlice<Int>, in blocks: inout [NoteBlock], _ change: (inout NoteBlock) throws -> T) rethrows -> T {
        let index = path.first!
        if path.count == 1 { return try change(&blocks[index]) }
        var children = blocks[index].children
        let result = try update(at: path.dropFirst(), in: &children, change)
        blocks[index].children = children
        return result
    }

    /// The list that holds the block at `path`.
    static func updateSiblings<T>(of path: ArraySlice<Int>, in blocks: inout [NoteBlock], _ change: (inout [NoteBlock]) throws -> T) rethrows -> T {
        if path.count <= 1 { return try change(&blocks) }
        return try update(at: path.dropLast(), in: &blocks) { parent in
            var children = parent.children
            let result = try change(&children)
            parent.children = children
            return result
        }
    }

    static func visit(_ blocks: [NoteBlock], depth: Int = 0, _ body: (NoteBlock, Int) -> Void) {
        for block in blocks {
            body(block, depth)
            if block.hasChildren { visit(block.children, depth: depth + 1, body) }
        }
    }
}

// MARK: - Codec

public enum NoteDocumentCodec {
    public static let format = "open-note-editor/note"
    public static let schemaVersion = 1

    public static func decode(_ data: Data) throws -> NoteFile { try file(from: NoteJSON.parse(data)) }

    /// The same envelope form as it was read.
    public static func encode(_ file: NoteFile) throws -> Data { try json(of: file).serialized() }

    static func file(from json: NoteJSON) throws -> NoteFile {
        var file: NoteFile
        switch json {
        case .array(let items):
            file = NoteFile(envelope: .blockArray, blocks: items.map { NoteBlock(json: $0) })
        case .object(var object):
            guard let items = object["blocks"]?.arrayValue, isValid(object) else {
                throw NoteDocumentError(code: .invalidNote, message: "Invalid NoteFile: expected format '\(format)', schemaVersion >= 1, and blocks array.")
            }
            object["blocks"] = .array([])
            file = NoteFile(envelope: .file(object), blocks: items.map { NoteBlock(json: $0) })
        default:
            throw NoteDocumentError(code: .invalidNote, message: "Expected a NoteFile or an array of blocks.")
        }
        var seen: Set<ByteKey> = []
        for index in file.blocks.indices { file.blocks[index].addTemporaryIDs(&seen) }
        return file
    }

    static func json(of file: NoteFile) throws -> NoteJSON {
        let blocks = NoteJSON.array(file.blocks.map(\.json))
        switch file.envelope {
        case .blockArray: return blocks
        case .file(var object):
            object["blocks"] = blocks
            guard isValid(object) else {
                throw NoteDocumentError(code: .invalidNote, message: "The note has no valid format or schemaVersion.")
            }
            return .object(object)
        }
    }

    private static func isValid(_ object: NoteJSONObject) -> Bool {
        guard object["format"]?.stringValue == format, let version = object["schemaVersion"]?.intValue, version >= 1 else { return false }
        switch object["appliedOperations"] {
        case nil: return true
        case .array(let ids)?: return ids.allSatisfy { $0.stringValue != nil }
        default: return false
        }
    }
}
