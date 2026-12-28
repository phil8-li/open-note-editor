import Foundation
import XCTest
@testable import NotesCore

@MainActor final class ProtectionTests: XCTestCase {
    private let protection = NoteBlockProtection(ids: ["t", "i", "locked"])

    private func mixed(_ text: String = "locked") -> NoteFile {
        var table = NoteEditing.table(rows: 1, columns: 1)
        table.setID("t")
        return .new(blocks: [
            Fixture.paragraph("a", "one"),
            table, NoteBlock(id: "i", type: "image", content: .absent),
            Fixture.paragraph("parent", "parent", children: [
                Fixture.paragraph("locked", text, children: [Fixture.paragraph("child", "inside")]),
                Fixture.paragraph("sibling", "free")
            ]),
            NoteBlock(id: "unknown", type: "future", children: [Fixture.paragraph("nested", "inside")]),
            Fixture.paragraph("b", "two", type: "heading")
        ])
    }

    private func open(_ file: NoteFile) async -> NoteDocumentSession {
        let host = TestHost()
        await host.put(file, noteVersion("v1"), at: key())
        let session = NoteDocumentSession(key: key(), host: host, drafts: MemoryDrafts(), blockProtection: protection)
        await session.load()
        return session
    }

    func testHostChoosesBlocksOnEachLoad() async throws {
        let host = TestHost { file in
            NoteBlockProtection(ids: file.blocks.filter { $0.access == .table || $0.access == .media }.compactMap(\.id))
        }
        await host.put(mixed(), noteVersion("v1"), at: key())
        let session = await openSession(host)
        XCTAssertThrowsError(try session.apply([.remove(ids: ["t", "i"])]))
        let other = NoteBlock(id: "second", type: "image", content: .absent)
        await host.put(.new(blocks: [other]), noteVersion("v2"), at: key())
        await session.load()
        XCTAssertThrowsError(try session.apply([.remove(ids: ["second"])])) {
            XCTAssertEqual(($0 as? NoteOperationError)?.code, .protectedBlock)
        }
    }

    func testEngineRejectsWholeBatchBeforeRecordingIt() throws {
        let file = mixed()
        let context = NoteOperationContext(scope: alpha, documentID: "1", baseVersion: noteVersion("v1"), operationID: .make())
        var ledger = NoteOperationLedger()
        let added = [Fixture.paragraph("new", "new")]
        let attempts: [NoteOperation] = [
            .remove(ids: ["b", "i"]), .remove(ids: ["parent"]), .remove(ids: ["child"]),
            .replace(id: "parent", blocks: added), .replace(id: "locked", blocks: added),
            .replaceText(id: "t", cell: .init(row: 0, column: 0), from: 0, to: 0, expect: "", text: "cell"),
            replaceText("child", 0, 1, "i", "I"), replaceText("nested", 0, 0, "", "x"),
            .update(id: "i", blockType: "paragraph", props: nil),
            .update(id: "locked", blockType: nil, props: .init([("checked", .bool(true))])),
            .insert(place: .inside("unknown"), blocks: added), .insert(place: .before("child"), blocks: added),
            .move(ids: ["b", "parent"], place: .start), .move(ids: ["locked"], place: .after("sibling")),
            .move(ids: ["b"], place: .inside("locked")), .move(ids: ["b"], place: .after("nested")),
            .move(ids: ["child"], place: .end)
        ]
        for operation in attempts {
            let batch = [replaceText("a", 0, 0, "", "x"), operation]
            XCTAssertThrowsError(try NoteOperationEngine.apply(batch, to: file, context: context, ledger: &ledger, protection: protection)) {
                XCTAssertEqual(($0 as? NoteOperationError)?.code, .protectedBlock)
                XCTAssertEqual(($0 as? NoteOperationError)?.index, 1)
            }
            XCTAssertEqual(ledger, NoteOperationLedger())
        }
        let insert = NoteOperation.insert(place: .before("locked"), blocks: added)
        guard case .applied(let next, _) = try NoteOperationEngine.apply([insert], to: file, context: context, ledger: &ledger,
                                                                         protection: protection) else { return XCTFail() }
        XCTAssertEqual(next.block(id: "parent")?.children.map(\.id), ["new", "locked", "sibling"])
    }

    func testBackspaceJoinCutPasteReplacementAndAutocorrection() async throws {
        let file = mixed(), session = await open(file)
        let view = NoteEditorProjection(file: file, protection: protection)
        XCTAssertEqual(view.lines.filter(\.isProtected).map(\.blockID), ["t", "i", "locked", "child", "unknown", "nested"])
        XCTAssertEqual(view.lines[5].text, "inside")
        for index in view.lines.indices where view.lines[index].isProtected {
            let start = view.start(of: index), end = start + view.lines[index].length
            XCTAssertFalse(view.isSimple(from: start, to: end, text: "replacement"))
            XCTAssertTrue(view.change(line: index, to: "correction", in: file).isEmpty)
            for (from, to, text) in [(start - 1, start, ""), (end, end + 1, ""), (start, start, "\n"),
                                     (start, end, ""), (start, end, "replace"), (start, end, "paste\ntext"),
                                     (start - 1, end + 1, ""), (0, view.length, "all")] {
                let edit = view.edit(from: from, to: to, text: text, caret: to, in: file)
                XCTAssertTrue(edit.operations.isEmpty)
            }
        }
        // Bypass the view, as an input service or a programmatic command might.
        let raw = NoteEditorProjection(file: file)
        let attempts = [
            raw.change(line: 4, to: "autocorrect", in: file),
            raw.edit(from: view.start(of: 4) + 2, to: view.start(of: 4) + 2, text: "\n", in: file).operations,
            raw.edit(from: 2, to: view.start(of: 3) + 1, text: "paste\ntext", in: file).operations,
            raw.edit(from: 3, to: 4, text: "", caret: 3, in: file).operations,
            raw.edit(from: view.start(of: 3) - 1, to: view.start(of: 3), text: "", caret: view.start(of: 3), in: file).operations
        ]
        let revision = session.revision
        for list in attempts {
            XCTAssertFalse(list.isEmpty)
            XCTAssertThrowsError(try session.apply(list))
        }
        for target in [caret("child", 0), range("a", 1, "b", 2), caret("unknown", 0)] {
            let draft = NoteDictationDraft(id: UUID(), key: key(), rawTranscript: "word", editedText: "word", insertion: target)
            XCTAssertThrowsError(try session.insert(draft)) { XCTAssertEqual(($0 as? NoteOperationError)?.code, .protectedBlock) }
        }
        XCTAssertEqual(session.file, file)
        XCTAssertEqual(session.revision, revision)
        XCTAssertFalse(session.canUndo)
    }

    func testCommandsAndHistory() async throws {
        let file = mixed(), session = await open(file)
        for (command, selection) in [(NotesCommandID.indent, caret("sibling", 0)), (NotesCommandID.outdent, caret("locked", 0)),
                                     (NotesCommandID.heading1, caret("child", 0)), (NotesCommandID.bold, range("locked", 0, "locked", 2))] {
            let list = NoteEditing.operations(for: command, in: file, selection: selection)
            XCTAssertFalse(list.isEmpty)
            XCTAssertThrowsError(try session.apply(list))
        }
        let mark = NoteEditing.operations(for: NotesCommandID.bold, in: file, selection: range("parent", 0, "parent", 2))
        try session.apply(mark)
        try session.apply([.remove(ids: ["a"])])
        session.undo()
        XCTAssertEqual(session.file.block(id: "a"), file.block(id: "a"))
        session.undo()
        XCTAssertEqual(session.file, file)
        session.redo()
        session.redo()
        XCTAssertNil(session.file.block(id: "a"))
        XCTAssertEqual(session.file.block(id: "locked"), file.block(id: "locked"))

        try session.apply([replaceText("sibling", 0, 0, "", "x")])
        try session.apply([replaceText("sibling", 0, 0, "", "y")])
        session.undo()
        XCTAssertTrue(session.canUndo && session.canRedo)
        session.blockProtection = .init(ids: ["t", "i", "locked", "sibling"])
        session.undo()
        session.redo()
        XCTAssertEqual(session.file.text("sibling"), "xfree")
        XCTAssertFalse(session.canUndo || session.canRedo)
    }

    func testNewProtectedRootsAndTemporaryIDs() async throws {
        let file = try NoteDocumentCodec.decode(Data(#"[{"id":"a","type":"paragraph","content":"one","children":[{"type":"future","n":1.0}]}]"#.utf8))
        let session = await open(file)
        let child = file.blocks[0].children[0]
        XCTAssertThrowsError(try session.apply([.remove(ids: ["a"])]))
        try session.apply(NoteEditing.operations(for: NotesCommandID.bold, in: file, selection: range("a", 0, "a", 2)))
        XCTAssertEqual(session.file.blocks[0].children[0].id, child.id)
        XCTAssertEqual(session.file.blocks[0].children[0].json, child.json)
        let insert = NoteOperation.insert(place: .end, blocks: [Fixture.paragraph("locked", "keep")])
        XCTAssertThrowsError(try session.apply([insert, .remove(ids: ["locked"])]))
        XCTAssertNil(session.file.block(id: "locked"))
        try session.apply([insert])
        session.undo()
        XCTAssertEqual(session.file.text("locked"), "keep")
        try session.apply([replaceText("a", 0, 0, "", "x")])
        session.undo()
        XCTAssertEqual(session.file.text("a"), "one")
        XCTAssertEqual(session.file.text("locked"), "keep")
    }

    func testIDsUseBytesAndAnUnknownCopyCannotBeUndone() async throws {
        let first = "\u{e9}", second = "e\u{301}"
        let unknown = NoteBlock(id: "unknown", type: "future")
        let session = await open(.new(blocks: [Fixture.paragraph(first, "one"), Fixture.paragraph(second, "two"), unknown]))
        session.blockProtection = .init(ids: [first])
        XCTAssertThrowsError(try session.apply([.remove(ids: [first])]))
        try session.apply([replaceText(second, 0, 0, "", "x")], coalesce: true)
        var copy = unknown
        copy.setID("copy")
        try session.apply([.insert(place: .end, blocks: [copy])], coalesce: true)
        session.undo()
        XCTAssertEqual(session.file.block(id: "copy"), copy)
        XCTAssertEqual(session.file.text(first), "one")
        XCTAssertEqual(session.file.text(second), "xtwo")
        XCTAssertFalse(session.canUndo || session.canRedo)
    }

    func testFixedSeedMixedEditsPreserveProtectedJSONAndParents() async throws {
        var seed: UInt64 = 0xB10C
        func random(_ bound: Int) -> Int {
            seed = seed &* 6364136223846793005 &+ 1442695040888963407
            return Int((seed >> 32) % UInt64(bound))
        }
        var accepted = 0, refused = 0
        for round in 0..<12 {
            let file = mixed(["", "abc", "👋🏽", "e\u{301}"][random(4)])
            let session = await open(file)
            let roots = ["t", "i", "locked", "unknown"]
            for step in 0..<80 {
                let before = session.file, view = NoteEditorProjection(file: before)
                let line = view.lines[random(view.lines.count)], id = line.blockID
                let other = view.lines[random(view.lines.count)].blockID
                let new = Fixture.paragraph("new-\(step)", "text")
                do {
                    switch random(11) {
                    case 0: session.undo()
                    case 1: session.redo()
                    case 2: try session.apply([.move(ids: [id], place: .inside(other))])
                    case 3: try session.apply([.remove(ids: [id])])
                    case 4: try session.apply([.replace(id: id, blocks: [new])])
                    case 5: try session.apply([.insert(place: .after(id), blocks: [new])])
                    case 6: try session.apply([.update(id: id, blockType: "quote", props: nil)])
                    case 7: try session.apply([replaceText(id, 0, 0, "", "x")])
                    case 8: try session.apply([.move(ids: [id], place: .before(other))])
                    default:
                        let a = view.start(of: random(view.lines.count)), b = view.start(of: random(view.lines.count))
                        try session.apply(view.edit(from: min(a, b), to: max(a, b), text: ["", "x", "a\nb"][random(3)], in: before).operations)
                    }
                    if session.file != before { accepted += 1 }
                } catch let error as NoteOperationError {
                    if error.code == .protectedBlock { refused += 1 }
                    XCTAssertEqual(session.file, before)
                }
                let after = session.file
                for root in roots {
                    XCTAssertEqual(after.block(id: root)?.json, file.block(id: root)?.json, "round \(round), step \(step)")
                    XCTAssertEqual(after.allIDs.filter { $0 == root }.count, 1)
                }
                XCTAssertEqual(after.blocks.compactMap(\.id).filter { ["t", "i", "parent", "unknown"].contains($0) },
                               ["t", "i", "parent", "unknown"])
                XCTAssertTrue(after.block(id: "parent")?.children.contains { $0.id == "locked" } == true)
            }
        }
        XCTAssertGreaterThan(accepted, 100)
        XCTAssertGreaterThan(refused, 100)
    }
}
