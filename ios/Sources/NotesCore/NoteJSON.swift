import Foundation

/// A number as it was written: "1", "1.0" and "1e3" stay different.
public struct NoteJSONNumber: Hashable, Sendable {
    public let literal: String
    public init(literal: String) { self.literal = literal }
    public init(_ value: Int) { literal = String(value) }
    public var intValue: Int? { Int(literal) ?? Double(literal).flatMap { Int(exactly: $0) } }
    public var doubleValue: Double? { Double(literal) }
}

/// JSON that is written back as it was read: key order and number text included.
public indirect enum NoteJSON: Equatable, Sendable {
    case null
    case bool(Bool)
    case number(NoteJSONNumber)
    case string(String)
    case array([NoteJSON])
    case object(NoteJSONObject)

    /// Throws `invalid-note` for text that is not JSON, and for a lone surrogate, which a Swift string cannot hold.
    public static func parse(_ data: Data) throws -> NoteJSON {
        let result: Result<NoteJSON, NoteDocumentError> = data.withUnsafeBytes { raw in
            var parser = NoteJSONParser(bytes: raw.bindMemory(to: UInt8.self))
            do { return .success(try parser.document()) }
            catch let error as NoteDocumentError { return .failure(error) }
            catch { return .failure(NoteJSONParser.invalid) }
        }
        return try result.get()
    }

    /// Compact, keys in stored order, `/` is not escaped.
    public func serialized() -> Data {
        var out: [UInt8] = []
        out.reserveCapacity(1024)
        write(to: &out)
        return Data(out)
    }

    public static func == (a: Self, b: Self) -> Bool {
        switch (a, b) {
        case (.null, .null): return true
        case (.bool(let x), .bool(let y)): return x == y
        case (.number(let x), .number(let y)): return sameBytes(x.literal, y.literal)
        case (.string(let x), .string(let y)): return sameBytes(x, y)
        case (.array(let x), .array(let y)): return x == y
        case (.object(let x), .object(let y)): return x == y
        default: return false
        }
    }

    public var stringValue: String? { if case .string(let value) = self { value } else { nil } }
    public var boolValue: Bool? { if case .bool(let value) = self { value } else { nil } }
    public var intValue: Int? { if case .number(let value) = self { value.intValue } else { nil } }
    public var arrayValue: [NoteJSON]? { if case .array(let value) = self { value } else { nil } }
    public var objectValue: NoteJSONObject? { if case .object(let value) = self { value } else { nil } }

    func write(to out: inout [UInt8]) {
        switch self {
        case .null: out.append(contentsOf: "null".utf8)
        case .bool(let value): out.append(contentsOf: (value ? "true" : "false").utf8)
        case .number(let value): out.append(contentsOf: value.literal.utf8)
        case .string(let value): Self.write(value, to: &out)
        case .array(let items):
            out.append(UInt8(ascii: "["))
            for (index, item) in items.enumerated() {
                if index > 0 { out.append(UInt8(ascii: ",")) }
                item.write(to: &out)
            }
            out.append(UInt8(ascii: "]"))
        case .object(let object):
            out.append(UInt8(ascii: "{"))
            var first = true
            object.forEach { key, value in
                if !first { out.append(UInt8(ascii: ",")) }
                first = false
                Self.write(key, to: &out)
                out.append(UInt8(ascii: ":"))
                value.write(to: &out)
            }
            out.append(UInt8(ascii: "}"))
        }
    }

    /// The escapes of JSON.stringify.
    static func write(_ text: String, to out: inout [UInt8]) {
        let hex = Array("0123456789abcdef".utf8)
        out.append(0x22)
        for byte in text.utf8 {
            switch byte {
            case 0x22: out.append(contentsOf: [0x5c, 0x22])
            case 0x5c: out.append(contentsOf: [0x5c, 0x5c])
            case 0x08: out.append(contentsOf: [0x5c, 0x62])
            case 0x09: out.append(contentsOf: [0x5c, 0x74])
            case 0x0a: out.append(contentsOf: [0x5c, 0x6e])
            case 0x0c: out.append(contentsOf: [0x5c, 0x66])
            case 0x0d: out.append(contentsOf: [0x5c, 0x72])
            case 0x00..<0x20:
                out.append(contentsOf: [0x5c, 0x75, 0x30, 0x30, hex[Int(byte >> 4)], hex[Int(byte & 15)]])
            default: out.append(byte)
            }
        }
        out.append(0x22)
    }
}

/// An object that keeps the order of its keys.
public struct NoteJSONObject: Equatable, Sendable {
    public private(set) var keys: [String]
    private var values: [NoteJSON]
    /// Only for large objects. Small ones are searched in order.
    private var index: [ByteKey: Int]?
    private static let indexLimit = 24

    public init() {
        keys = []
        values = []
        index = nil
    }

    public init(_ pairs: [(String, NoteJSON)]) {
        self.init()
        for (key, value) in pairs { self[key] = value }
    }

    public var isEmpty: Bool { keys.isEmpty }
    public var count: Int { keys.count }

    private func position(of key: String) -> Int? {
        if let index { return index[ByteKey(key)] }
        for i in keys.indices where sameBytes(keys[i], key) { return i }
        return nil
    }

    /// Setting a present key keeps its place, a new key goes last, nil removes the key.
    public subscript(key: String) -> NoteJSON? {
        get { position(of: key).map { values[$0] } }
        set {
            if let at = position(of: key) {
                if let newValue {
                    values[at] = newValue
                } else {
                    keys.remove(at: at)
                    values.remove(at: at)
                    if index != nil { rebuildIndex() }
                }
            } else if let newValue {
                keys.append(key)
                values.append(newValue)
                if index != nil { index?[ByteKey(key)] = keys.count - 1 }
                else if keys.count > Self.indexLimit { rebuildIndex() }
            }
        }
    }

    private mutating func rebuildIndex() {
        guard keys.count > Self.indexLimit else { index = nil; return }
        var next: [ByteKey: Int] = [:]
        next.reserveCapacity(keys.count)
        for (at, key) in keys.enumerated() { next[ByteKey(key)] = at }
        index = next
    }

    func forEach(_ body: (String, NoteJSON) -> Void) {
        for i in keys.indices { body(keys[i], values[i]) }
    }

    func hasOnly(_ allowed: [String]) -> Bool {
        keys.allSatisfy { key in allowed.contains { sameBytes($0, key) } }
    }

    /// The order of keys does not count.
    public static func == (a: Self, b: Self) -> Bool {
        guard a.keys.count == b.keys.count else { return false }
        for i in a.keys.indices {
            if i < b.keys.count, sameBytes(a.keys[i], b.keys[i]) {
                if a.values[i] != b.values[i] { return false }
            } else {
                guard let other = b[a.keys[i]], other == a.values[i] else { return false }
            }
        }
        return true
    }
}

struct NoteJSONParser {
    static let invalid = NoteDocumentError(code: .invalidNote, message: "The note is not valid JSON.")
    static let surrogate = NoteDocumentError(code: .invalidNote, message: "The note has a lone surrogate, which cannot be kept as text.")
    static let twice = NoteDocumentError(code: .invalidNote, message: "An object of the note has the same key twice. One of them would be lost.")
    static let tooDeep = NoteDocumentError(code: .invalidNote, message: "The note is nested too deeply.")
    static let maximumDepth = 512

    let bytes: UnsafeBufferPointer<UInt8>
    var at = 0
    var depth = 0

    init(bytes: UnsafeBufferPointer<UInt8>) { self.bytes = bytes }

    mutating func document() throws -> NoteJSON {
        let result = try value()
        skipSpace()
        guard at == bytes.count else { throw Self.invalid }
        return result
    }

    private var peek: UInt8? { at < bytes.count ? bytes[at] : nil }

    private mutating func skipSpace() {
        while at < bytes.count {
            switch bytes[at] {
            case 0x20, 0x09, 0x0a, 0x0d: at += 1
            default: return
            }
        }
    }

    private mutating func value() throws -> NoteJSON {
        skipSpace()
        guard let byte = peek else { throw Self.invalid }
        switch byte {
        case UInt8(ascii: "{"): return try object()
        case UInt8(ascii: "["): return try array()
        case UInt8(ascii: "\""): return .string(try string())
        case UInt8(ascii: "t"): try word("true"); return .bool(true)
        case UInt8(ascii: "f"): try word("false"); return .bool(false)
        case UInt8(ascii: "n"): try word("null"); return .null
        default: return .number(try number())
        }
    }

    private mutating func word(_ text: StaticString) throws {
        let count = text.utf8CodeUnitCount
        guard at + count <= bytes.count else { throw Self.invalid }
        for i in 0..<count where bytes[at + i] != text.utf8Start[i] { throw Self.invalid }
        at += count
    }

    private mutating func enter() throws {
        depth += 1
        if depth > Self.maximumDepth { throw Self.tooDeep }
    }

    private mutating func object() throws -> NoteJSON {
        try enter()
        defer { depth -= 1 }
        at += 1
        var result = NoteJSONObject()
        skipSpace()
        if peek == UInt8(ascii: "}") { at += 1; return .object(result) }
        while true {
            skipSpace()
            guard peek == UInt8(ascii: "\"") else { throw Self.invalid }
            let key = try string()
            skipSpace()
            guard peek == UInt8(ascii: ":") else { throw Self.invalid }
            at += 1
            let count = result.count
            result[key] = try value()
            if result.count == count { throw Self.twice }
            skipSpace()
            if peek == UInt8(ascii: ",") { at += 1; continue }
            guard peek == UInt8(ascii: "}") else { throw Self.invalid }
            at += 1
            return .object(result)
        }
    }

    private mutating func array() throws -> NoteJSON {
        try enter()
        defer { depth -= 1 }
        at += 1
        var result: [NoteJSON] = []
        skipSpace()
        if peek == UInt8(ascii: "]") { at += 1; return .array(result) }
        while true {
            result.append(try value())
            skipSpace()
            if peek == UInt8(ascii: ",") { at += 1; continue }
            guard peek == UInt8(ascii: "]") else { throw Self.invalid }
            at += 1
            return .array(result)
        }
    }

    private mutating func digits() -> Int {
        let start = at
        while let byte = peek, byte >= 0x30, byte <= 0x39 { at += 1 }
        return at - start
    }

    private mutating func number() throws -> NoteJSONNumber {
        let start = at
        if peek == UInt8(ascii: "-") { at += 1 }
        let first = peek
        let whole = digits()
        guard whole > 0, whole == 1 || first != UInt8(ascii: "0") else { throw Self.invalid }
        if peek == UInt8(ascii: ".") {
            at += 1
            guard digits() > 0 else { throw Self.invalid }
        }
        if peek == UInt8(ascii: "e") || peek == UInt8(ascii: "E") {
            at += 1
            if peek == UInt8(ascii: "+") || peek == UInt8(ascii: "-") { at += 1 }
            guard digits() > 0 else { throw Self.invalid }
        }
        return NoteJSONNumber(literal: String(decoding: bytes[start..<at], as: UTF8.self))
    }

    private mutating func hex4() throws -> UInt32 {
        guard at + 4 <= bytes.count else { throw Self.invalid }
        var value: UInt32 = 0
        for _ in 0..<4 {
            let byte = bytes[at]
            let digit: UInt32
            switch byte {
            case 0x30...0x39: digit = UInt32(byte - 0x30)
            case 0x41...0x46: digit = UInt32(byte - 0x41 + 10)
            case 0x61...0x66: digit = UInt32(byte - 0x61 + 10)
            default: throw Self.invalid
            }
            value = value << 4 | digit
            at += 1
        }
        return value
    }

    private static func text(_ slice: some Collection<UInt8>) throws -> String {
        // Repairing the text would write U+FFFD into the note.
        guard let text = String(validating: slice, as: UTF8.self) else { throw invalid }
        return text
    }

    private mutating func string() throws -> String {
        at += 1
        let start = at
        while at < bytes.count, bytes[at] != 0x22, bytes[at] != 0x5c {
            if bytes[at] < 0x20 { throw Self.invalid }
            at += 1
        }
        guard at < bytes.count else { throw Self.invalid }
        if bytes[at] == 0x22 {
            defer { at += 1 }
            return try Self.text(bytes[start..<at])
        }
        var out = Array(bytes[start..<at])
        while true {
            guard at < bytes.count else { throw Self.invalid }
            let byte = bytes[at]
            at += 1
            if byte == 0x22 { return try Self.text(out) }
            if byte < 0x20 { throw Self.invalid }
            if byte != 0x5c { out.append(byte); continue }
            guard at < bytes.count else { throw Self.invalid }
            let escape = bytes[at]
            at += 1
            switch escape {
            case UInt8(ascii: "\""), UInt8(ascii: "\\"), UInt8(ascii: "/"): out.append(escape)
            case UInt8(ascii: "b"): out.append(0x08)
            case UInt8(ascii: "f"): out.append(0x0c)
            case UInt8(ascii: "n"): out.append(0x0a)
            case UInt8(ascii: "r"): out.append(0x0d)
            case UInt8(ascii: "t"): out.append(0x09)
            case UInt8(ascii: "u"):
                var code = try hex4()
                if (0xdc00...0xdfff).contains(code) { throw Self.surrogate }
                if (0xd800...0xdbff).contains(code) {
                    guard at + 1 < bytes.count, bytes[at] == 0x5c, bytes[at + 1] == UInt8(ascii: "u") else { throw Self.surrogate }
                    at += 2
                    let low = try hex4()
                    guard (0xdc00...0xdfff).contains(low) else { throw Self.surrogate }
                    code = 0x10000 + (code - 0xd800) << 10 + (low - 0xdc00)
                }
                guard let scalar = Unicode.Scalar(code) else { throw Self.invalid }
                out.append(contentsOf: UTF8.encode(scalar)!)
            default: throw Self.invalid
            }
        }
    }
}
