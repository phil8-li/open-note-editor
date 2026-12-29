import Foundation
import XCTest
@testable import NotesCore

/// E02, E03: checked operations, applied once.
final class OperationTests: XCTestCase {
    private func code(_ operations: [NoteOperation], _ file: NoteFile) -> NoteOperationError.Code? {
        do { _ = try applying(operations, to: file); return nil } catch { return (error as? NoteOperationError)?.code }
    }

    func testJSONOfTheSixOperations() throws {
        let block = Fixture.paragraph("x", "X")
        let operations: [NoteOperation] = [
            .insert(place: .start, blocks: [block]), .insert(place: .inside("a"), blocks: [block]), .replace(id: "a", blocks: [block]),
            .update(id: "a", blockType: "heading", props: NoteJSONObject([("level", .number(.init(2)))])), .update(id: "a", blockType: nil, props: NoteJSONObject()),
            replaceText("a", 0, 1, "x", "y"), .replaceText(id: "a", cell: .init(row: 1, column: 2), from: 0, to: 0, expect: "", text: "z"),
            .remove(ids: ["a", "b"]), .move(ids: ["a"], place: .after("b")), .move(ids: ["a"], place: .end)
        ]
        for operation in operations { XCTAssertEqual(try NoteOperation(json: operation.json), operation) }
        XCTAssertEqual(String(decoding: operations[6].json.serialized(), as: UTF8.self), #"{"type":"replaceText","id":"a","cell":[1,2],"from":0,"to":0,"expect":"","text":"z"}"#)
        for text in [#"{"type":"zap"}"#, #"{"type":"remove","ids":["a"],"x":1}"#, #"{"type":"move","ids":["a"],"place":{"before":"a","at":"end"}}"#, "[]"] {
            XCTAssertThrowsError(try NoteOperation(json: NoteJSON.parse(Data(text.utf8))), text)
        }
    }

    /// Made with `operationsDigest` of the web engine.
    func testDigestIsTheOneOfTheWebEngine() throws {
        XCTAssertEqual(NoteOperationEngine.digest([replaceText("p1", 0, 2, "Su", "é😀/")]), "591dd84f83ec8b249793235040da590b")
        let props = try NoteJSON.parse(Data(#"{"z":1.0,"a":1e21,"m":0.0000001,"k":-12.50,"b":[1e3,true,null,123456789.125]}"#.utf8)).objectValue!
        XCTAssertEqual(NoteOperationEngine.digest([.update(id: "a", blockType: nil, props: props)]), "9643f9569f11136341fd5c1538d4a60b")
    }

    func testAllOrNothing() {
        let file = Fixture.note("one", "two")
        XCTAssertEqual(code([replaceText("b1", 0, 3, "one", "1"), .remove(ids: ["gone"])], file), .blockMissing)
        XCTAssertEqual(code([replaceText("b1", 0, 3, "two", "1")], file), .textChanged)
        XCTAssertEqual(code([replaceText("b1", 0, 9, "one", "1")], file), .textChanged)
        XCTAssertEqual(code([replaceText("b1", 2, 1, "", "1")], file), .invalidOperation)
        XCTAssertEqual(code([.insert(place: .end, blocks: [])], file), .invalidOperation)
        XCTAssertEqual(code([.insert(place: .end, blocks: [Fixture.paragraph("b1", "again")])], file), .invalidOperation)
        XCTAssertEqual(code([.insert(place: .end, blocks: [NoteBlock(newID: nil, type: "madeUp")])], file), .schemaRejected)
        XCTAssertEqual(code([.update(id: "b1", blockType: nil, props: NoteJSONObject([("textAlignment", .string("up"))]))], file), .schemaRejected)
        XCTAssertEqual(code([.update(id: "b1", blockType: "image", props: nil)], file), .schemaRejected)
        XCTAssertEqual(code([.move(ids: ["b1"], place: .inside("b1"))], file), .invalidOperation)
        XCTAssertEqual(code(Array(repeating: .remove(ids: ["b1"]), count: 1_001), file), .tooLarge)
        XCTAssertEqual(code([replaceText("b1", 0, 0, "", String(repeating: "x", count: 1_000_001))], file), .tooLarge)
    }

    func testSplitCharactersAreRefused() {
        let family = "a👩‍👩‍👧‍👦b"
        XCTAssertEqual(code([replaceText("b1", 1, 3, "👩", "")], Fixture.note(family)), .graphemeSplit)
        XCTAssertEqual(code([replaceText("b1", 2, 2, "", "x")], Fixture.note(family)), .graphemeSplit)
        XCTAssertNil(code([replaceText("b1", 1, 12, "👩‍👩‍👧‍👦", "")], Fixture.note(family)))
    }

    func testDeterministicIDs() throws {
        let nested = NoteBlock(newID: nil, type: "bulletListItem", children: [NoteBlock(newID: nil, type: "paragraph"), NoteBlock(newID: nil, type: "paragraph")])
        let next = try applying([
            .insert(place: .start, blocks: [NoteBlock(newID: nil, type: "paragraph"), nested]),
            .insert(place: .end, blocks: [NoteBlock(newID: nil, type: "paragraph")])
        ], to: Fixture.note("one"), id: "op")
        XCTAssertEqual(next.allIDs, ["op/0", "op/1", "op/n0", "op/n1", "b1", "op/2"])
        let all = try applying([.remove(ids: ["b1"])], to: Fixture.note("one"), id: "op")
        XCTAssertEqual(all.allIDs, ["op/0"])
    }

    func testReplaceTextKeepsMarks() throws {
        let file = try NoteDocumentCodec.decode(Fixture.web)
        let next = try applying([replaceText("p1", 13, 17, "bold", "very bold"), replaceText("p1", 0, 0, "", "A ")], to: file)
        guard case .inline(let items) = next.block(id: "p1")!.content else { return XCTFail() }
        XCTAssertEqual(NoteInlineText.plain(items), "A Summary with very bold and reference")
        XCTAssertEqual(items[1], .text("very bold", styles: { var s = NoteStyles(); s[.bold] = true; return s }()))
        guard case .link(let href, let content) = items[3].kind, case .text(_, let styles) = content[0].kind else { return XCTFail() }
        XCTAssertEqual(href, "https://example.com/spec")
        XCTAssertTrue(styles[.italic])
    }

    func testTypeChangeKeepsTextChildrenAndUnknownProps() throws {
        let file = try NoteDocumentCodec.decode(Data(Fixture.mixed.utf8))
        let next = try applying([.update(id: "m1", blockType: "paragraph", props: nil), .update(id: "m2", blockType: "bulletListItem", props: nil)], to: file)
        XCTAssertEqual(next.block(id: "m1")?.props, NoteJSONObject([("futureProp", .string("kept"))]))
        XCTAssertEqual(next.block(id: "m2")?.children, file.block(id: "m2")?.children)
        XCTAssertEqual(next.block(id: "m2")?.content, file.block(id: "m2")?.content)
        // Marks would be lost in a code block.
        XCTAssertEqual(code([.update(id: "m2", blockType: "codeBlock", props: nil)], file), .schemaRejected)
        XCTAssertEqual(code([.update(id: "m4", blockType: "paragraph", props: nil)], file), .protectedBlock)
    }

    func testUnknownContentCanBeCopiedButNotMoved() throws {
        let file = try NoteDocumentCodec.decode(Data(Fixture.mixed.utf8))
        XCTAssertThrowsError(try applying([.move(ids: ["m4", "m2a", "m2"], place: .start)], to: file))
        XCTAssertThrowsError(try applying([replaceText("m4a", 0, 0, "", "x")], to: file))
        let next = try applying([.move(ids: ["m2a", "m2"], place: .start)], to: file)
        XCTAssertEqual(next.allIDs.prefix(5), ["m2", "m2a", "m1", "m3", "m4"])
        XCTAssertEqual(next.block(id: "m4"), file.block(id: "m4"))
        var copy = file.block(id: "m4")!
        copy.setID("copy")
        copy.children = []
        XCTAssertNil(code([.insert(place: .end, blocks: [copy])], file))
    }

    func testLedger() throws {
        let file = Fixture.note("one")
        let context = NoteOperationContext(scope: alpha, documentID: "1", baseVersion: noteVersion("v1"), operationID: .init(rawValue: "op"))
        var ledger = NoteOperationLedger()
        let edit = [replaceText("b1", 0, 3, "one", "two")]
        guard case .applied(let next, let touched) = try NoteOperationEngine.apply(edit, to: file, context: context, ledger: &ledger) else { return XCTFail() }
        XCTAssertEqual(touched, ["b1"])
        XCTAssertEqual(try NoteOperationEngine.apply(edit, to: next, context: context, ledger: &ledger), .duplicate)
        XCTAssertEqual(try NoteOperationEngine.apply([.remove(ids: ["b1"])], to: next, context: context, ledger: &ledger), .refused(.payloadMismatch))
        // Folder and account may use the same raw ids. The same operation there is another note.
        let other = NoteOperationContext(scope: beta, documentID: "1", baseVersion: noteVersion("v1"), operationID: .init(rawValue: "op"))
        XCTAssertEqual(try NoteOperationEngine.apply(edit, to: file, context: other, ledger: &ledger), .refused(.documentMismatch))
        // After a restart the saved list is the proof.
        var empty = NoteOperationLedger()
        XCTAssertEqual(try NoteOperationEngine.apply(edit, to: next, context: context, ledger: &empty), .duplicate)
        XCTAssertEqual(try NoteOperationEngine.apply([], to: file, context: context, ledger: &empty), .unchanged)
        XCTAssertEqual(try NoteOperationEngine.apply([replaceText("b1", 0, 3, "one", "one")], to: file, context: context, ledger: &empty), .unchanged)
        XCTAssertThrowsError(try NoteOperationEngine.apply(edit, to: file, context: .init(scope: alpha, documentID: "1", baseVersion: noteVersion("v"), operationID: .init(rawValue: "")), ledger: &empty))

        var small = NoteOperationLedger(limit: 2)
        for name in ["a", "b", "c"] { small.record(.init(scope: alpha, documentID: "1", baseVersion: noteVersion("v"), operationID: .init(rawValue: name)), digest: "d") }
        func judge(_ name: String) -> NoteOperationLedger.Verdict { small.judge(.init(scope: alpha, documentID: "1", baseVersion: noteVersion("v"), operationID: .init(rawValue: name)), digest: "d") }
        XCTAssertEqual([judge("a"), judge("b"), judge("c")], [.new, .duplicate, .duplicate])
    }
}
