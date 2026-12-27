import Foundation
import XCTest
@testable import NotesCore

/// E01, E11: a note is written back as it was read.
final class DocumentTests: XCTestCase {
    private func bytes(_ text: String) throws -> String { String(decoding: try NoteJSON.parse(Data(text.utf8)).serialized(), as: UTF8.self) }

    func testKeepsKeyOrderNumbersAndSlashes() throws {
        for text in [
            #"{"z":1,"a":1.0,"m":[1e3,-0,0.10,1E+2,123456789012345678901234567890]}"#,
            #"{"url":"https://example.com/a/b","t":"\"\\\b\f\n\r\t\u0001"}"#,
            #"["é","é","👩‍👩‍👧‍👦","\#u{2028}"]"#, "[]", "{}", "true", "null", #""""#
        ] { XCTAssertEqual(try bytes(text), text) }
        XCTAssertEqual(try bytes(#" { "a" : [ 1 , 2 ] } "#), #"{"a":[1,2]}"#)
        XCTAssertEqual(try bytes(#""\u00e9\ud83d\ude00\/""#), #""é😀/""#)
    }

    func testRejectsWhatCannotBeKept() {
        for text in [#""\ud800""#, #""\udc00x""#, #""\ud800\u0041""#, #"{"a":"\ud83d"}"#] {
            XCTAssertThrowsError(try bytes(text)) { XCTAssertEqual(($0 as? NoteDocumentError)?.code, .invalidNote) }
        }
        for text in ["", "{", "[1,]", "{\"a\":1,}", "01", "1.", ".5", "+1", "nul", "\"a", "\"\n\"", "[1] 2", "'a'", "{a:1}", "\"\\x\"", "NaN"] {
            XCTAssertThrowsError(try bytes(text), text)
        }
        XCTAssertThrowsError(try NoteJSON.parse(Data([0x22, 0xff, 0x22])))
        XCTAssertThrowsError(try bytes(String(repeating: "[", count: 5_000)))
    }

    func testErrorsNameNoNoteText() {
        XCTAssertThrowsError(try NoteDocumentCodec.decode(Data(#"{"blocks":"secret words"}"#.utf8))) {
            XCTAssertFalse("\($0)".contains("secret"))
        }
    }

    func testComposedAndDecomposedTextAreDifferent() throws {
        XCTAssertNotEqual(NoteJSON.string("é"), .string("e\u{301}"))
        var object = NoteJSONObject()
        object["é"] = .number(.init(1))
        object["e\u{301}"] = .number(.init(2))
        XCTAssertEqual(object.keys.count, 2)
        XCTAssertNotEqual(NoteInline.text("é"), .text("e\u{301}"))
        let next = try applying([replaceText("b1", 0, 1, "é", "e\u{301}")], to: Fixture.note("é"))
        XCTAssertEqual(Array(next.text("b1")!.utf16), [0x65, 0x301])
    }

    func testObjectsKeepPlacesAndIgnoreOrderInEquality() {
        var many = NoteJSONObject()
        for index in 0..<60 { many["k\(index)"] = .number(.init(index)) }
        many["k3"] = .null
        many["k5"] = nil
        XCTAssertEqual(many.keys.prefix(6), ["k0", "k1", "k2", "k3", "k4", "k6"])
        XCTAssertEqual(many["k59"], .number(.init(59)))
        XCTAssertEqual(NoteJSONObject([("a", .null), ("b", .bool(true))]), NoteJSONObject([("b", .bool(true)), ("a", .null)]))
        XCTAssertNotEqual(NoteJSONNumber(literal: "1.0"), NoteJSONNumber(1))
        XCTAssertEqual(NoteJSONNumber(literal: "1.0").intValue, 1)
    }

    func testWebFixtureKeepsItsForm() throws {
        let source = try NoteJSON.parse(Fixture.web)
        let file = try NoteDocumentCodec.decode(Fixture.web)
        XCTAssertEqual(file.envelope, .blockArray)
        XCTAssertEqual(file.schemaVersion, 1)
        XCTAssertEqual(try NoteDocumentCodec.encode(file), source.serialized())
        XCTAssertTrue(file.blocks.allSatisfy { $0.access != .readOnly })
        XCTAssertEqual(file.block(id: "b1a")?.plainText, "Nested bullet")
        XCTAssertEqual(file.block(id: "p1")?.plainText, "Summary with bold and reference")
        XCTAssertNil(file.block(id: "tbl1")?.plainText)
    }

    func testEditOfOneBlockLeavesTheOthersEqual() throws {
        for data in [try Fixture.web, Data(Fixture.mixed.utf8)] {
            let file = try NoteDocumentCodec.decode(data)
            let id = file.blocks[1].id!, text = file.blocks[1].plainText!
            let next = try applying([replaceText(id, 0, 0, "", "新 😀 ")], to: file)
            let written = try NoteDocumentCodec.decode(NoteDocumentCodec.encode(next))
            XCTAssertEqual(written.blocks[1].plainText, "新 😀 " + text)
            XCTAssertEqual(written.blocks.count, file.blocks.count)
            for index in file.blocks.indices where index != 1 {
                XCTAssertEqual(written.blocks[index].json.serialized(), file.blocks[index].json.serialized())
            }
            XCTAssertEqual(written.blocks[1].children, file.blocks[1].children)
            XCTAssertEqual(written.blocks[1].props, file.blocks[1].props)
            let output = String(decoding: try NoteDocumentCodec.encode(next), as: UTF8.self)
            for name in ["unknownBlock", "unknownInline", "preservedProps", "preservedStyles"] { XCTAssertFalse(output.contains(name)) }
        }
    }

    func testEnvelopeKeepsExtraKeysAndTheLedger() throws {
        let file = try NoteDocumentCodec.decode(Data(Fixture.mixed.utf8))
        XCTAssertEqual(try NoteDocumentCodec.encode(file), try NoteJSON.parse(Data(Fixture.mixed.utf8)).serialized())
        let next = try applying([.remove(ids: ["m3"])], to: file, id: "native-1")
        XCTAssertEqual(next.appliedOperations, ["old-1", "native-1"])
        guard case .file(let before) = file.envelope, case .file(let after) = next.envelope else { return XCTFail() }
        XCTAssertEqual(after["operationLedger"]?.serialized, before["operationLedger"]?.serialized)
        XCTAssertEqual(after.keys, before.keys)
    }

    func testUnknownContentIsOneProtectedCharacter() throws {
        let file = try NoteDocumentCodec.decode(Data(Fixture.mixed.utf8))
        XCTAssertEqual(file.block(id: "m2")?.plainText, "你好 👋🏽 见 链接\u{FFFC} 完")
        XCTAssertEqual(file.block(id: "m4")?.access, .readOnly)
        XCTAssertEqual(file.block(id: "m4a")?.plainText, "inside")
        XCTAssertEqual(file.block(id: "m3")?.access, .media)
        // The web reader protects these forms too.
        for json in [#"{"type":"text","text":"a","extra":1}"#, #"{"type":"text","text":"","styles":{"bold":true}}"#, #"{"type":"link","href":"x","content":[]}"#, "7"] {
            guard case .unknown = NoteInline(json: try NoteJSON.parse(Data(json.utf8))).kind else { return XCTFail(json) }
        }
    }

    func testMissingIDIsWrittenOnlyWithAnEdit() throws {
        let file = try NoteDocumentCodec.decode(Data(Fixture.mixed.utf8))
        let last = file.blocks[4]
        XCTAssertNotNil(last.id)
        XCTAssertFalse(last.json.objectValue!.keys.contains("id"))
        let other = try applying([replaceText("m2a", 0, 5, "plain", "simple")], to: file)
        XCTAssertFalse(other.blocks[4].json.objectValue!.keys.contains("id"))
        XCTAssertEqual(other.block(id: last.id!)?.plainText, "no id")
        let edited = try applying([replaceText(last.id!, 0, 2, "no", "an")], to: file)
        XCTAssertEqual(edited.blocks[4].json.objectValue?["id"], .string(last.id!))
        XCTAssertEqual(edited.blocks[4].json.objectValue?["content"], .string("an id"))
        XCTAssertEqual(edited.blocks[4].json.objectValue?["color"], .string("#123"))
    }

    func testInvalidFilesAndNewerFormats() throws {
        for text in ["7", "{}", #"{"format":"x","schemaVersion":1,"blocks":[]}"#, #"{"format":"open-note-editor/note","schemaVersion":0,"blocks":[]}"#,
                     #"{"format":"open-note-editor/note","schemaVersion":1,"blocks":{}}"#,
                     #"{"format":"open-note-editor/note","schemaVersion":1,"blocks":[],"appliedOperations":[1]}"#] {
            XCTAssertThrowsError(try NoteDocumentCodec.decode(Data(text.utf8)), text)
        }
        let newer = #"{"format":"open-note-editor/note","schemaVersion":2,"blocks":[7]}"#
        let file = try NoteDocumentCodec.decode(Data(newer.utf8))
        XCTAssertTrue(file.isNewerThanReader)
        XCTAssertEqual(String(decoding: try NoteDocumentCodec.encode(file), as: UTF8.self), newer)
        XCTAssertEqual(String(decoding: try NoteDocumentCodec.encode(try NoteDocumentCodec.decode(Data("[]".utf8))), as: UTF8.self), "[]")
    }

    func testTitle() throws {
        var file = NoteFile.new(title: "A")
        file.title = ""
        XCTAssertEqual(file.title, "")
        XCTAssertTrue(String(decoding: try NoteDocumentCodec.encode(file), as: UTF8.self).contains(#""title":"""#))
        var array = NoteFile(envelope: .blockArray, blocks: [])
        array.title = "B"
        XCTAssertNil(array.title)
        XCTAssertFalse(array.canStoreTitle)
        var odd = try NoteDocumentCodec.decode(Data(#"{"format":"open-note-editor/note","schemaVersion":1,"title":{"x":1},"blocks":[]}"#.utf8))
        XCTAssertFalse(odd.canStoreTitle)
        let before = odd
        odd.title = "C"
        XCTAssertEqual(odd, before)
    }

    func testTableCellsKeepTheirForm() throws {
        let json = #"[{"id":"t","type":"table","content":{"type":"tableContent","columnWidths":[null,80.0],"rows":[{"cells":["a",[{"type":"text","text":"b","styles":{"bold":true}}]]},{"cells":[{"type":"tableCell","content":"c","props":{"colspan":1}},{"type":"tableCell","content":[],"props":{}}]}]}}]"#
        let file = try NoteDocumentCodec.decode(Data(json.utf8))
        XCTAssertEqual(file.blocks[0].access, .table)
        func edit(_ row: Int, _ column: Int, _ expect: String) -> NoteOperation {
            .replaceText(id: "t", cell: .init(row: row, column: column), from: 0, to: expect.utf16.count, expect: expect, text: "X")
        }
        let next = try applying([edit(0, 0, "a"), edit(0, 1, "b"), edit(1, 0, "c"), edit(1, 1, "")], to: file)
        XCTAssertEqual(String(decoding: try NoteDocumentCodec.encode(next), as: UTF8.self), json
            .replacingOccurrences(of: #""a""#, with: #""X""#).replacingOccurrences(of: #""text":"b""#, with: #""text":"X""#)
            .replacingOccurrences(of: #""content":"c""#, with: #""content":"X""#)
            .replacingOccurrences(of: #""content":[],"props":{}"#, with: #""content":[{"type":"text","text":"X","styles":{}}],"props":{}"#))
        XCTAssertThrowsError(try applying([edit(5, 0, "")], to: file))
        XCTAssertThrowsError(try applying([replaceText("t", 0, 0, "", "x")], to: file))
    }
}

private extension NoteJSON { var serialized: Data { serialized() } }
