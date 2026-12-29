import Foundation
import XCTest
@testable import NotesCore

/// E04, E21: UTF-16 positions, commands, and text view changes as operations.
final class EditingTests: XCTestCase {
    func testExactSelectionRange() {
        let view = NoteEditorProjection(file: .new(blocks: [plain("a", "a🌱"), plain("b", "end")]))
        let start = NoteTextPosition(blockID: "a", utf16Offset: 1)
        let end = NoteTextPosition(blockID: "b", utf16Offset: 2)
        XCTAssertEqual(view.exactRange(of: .init(anchor: end, head: start)), 1..<6)
        XCTAssertEqual(view.exactRange(of: .init(caret: start)), 1..<1)
        for offset in [-1, 2, 4] {
            XCTAssertNil(view.exactRange(of: .init(caret: .init(blockID: "a", utf16Offset: offset))))
        }
        XCTAssertNil(view.exactRange(of: .init(caret: .init(blockID: "gone", utf16Offset: 0))))
        let ambiguous = NoteEditorProjection(file: .new(blocks: [plain("a", "one"), plain("a", "two")]))
        XCTAssertNil(ambiguous.exactRange(of: .init(caret: start)))
    }

    func testBoundaries() {
        let text = "a👩‍👩‍👧‍👦e\u{301}\r\nक्षि🇩🇪"
        var offsets: Set<Int> = [0]
        var at = 0
        for character in text { at += String(character).utf16.count; offsets.insert(at) }
        for offset in 0...at {
            XCTAssertEqual(NoteTextBoundary.isBoundary(offset, in: text), offsets.contains(offset), "\(offset)")
            XCTAssertEqual(NoteTextBoundary.snap(offset, in: text, forward: false), offsets.filter { $0 <= offset }.max(), "\(offset)")
            XCTAssertEqual(NoteTextBoundary.snap(offset, in: text, forward: true), offsets.filter { $0 >= offset }.min(), "\(offset)")
        }
        XCTAssertEqual(NoteTextBoundary.snap(99, in: "ab", forward: true), 2)
        XCTAssertEqual(NoteTextBoundary.snap(-1, in: "ab", forward: true), 0)
        XCTAssertFalse(NoteTextBoundary.isBoundary(5, in: "ab"))
    }

    private func plain(_ id: String, _ text: String) -> NoteBlock { NoteBlock(id: id, type: "paragraph", content: .inline([.text(text)])) }

    private func styled(_ text: String, _ flags: NoteStyles.Flag...) -> NoteInline {
        var styles = NoteStyles()
        for flag in flags { styles[flag] = true }
        return .text(text, styles: styles)
    }

    /// The text view can report the whole paragraph with its line break as changed, when only one letter was typed.
    func testAWideReportOfALetterStaysInItsBlock() throws {
        let heading = NoteBlock(id: "h", type: "heading", props: NoteJSONObject([("level", .number(.init(1)))]), content: .inline([.text("Alpha Field Log")]))
        let below = NoteBlock(id: "p", type: "paragraph", content: .inline([.text("记录今日进度 🚀 "), styled("summary", .bold)]))
        for at in [0, 5, 15] {
            for isKnown in [true, false] {
                var file = NoteFile.new(blocks: [heading, below]), caret = at, expected = "Alpha Field Log"
                for key in " E2EOK" {
                    let projection = NoteEditorProjection(file: file), old = projection.text
                    let new = old.utf16Slice(0, caret) + String(key) + old.utf16Slice(caret, projection.length)
                    let edit = try XCTUnwrap(projection.textEdit(touched: 0..<projection.start(of: 1), typed: isKnown ? caret..<caret : nil, newLength: new.utf16.count) {
                        new.utf16Slice($0.lowerBound, $0.upperBound)
                    })
                    // Without the typed range, a space before a space can be either of the two.
                    if isKnown { XCTAssertEqual(edit.from, caret) }
                    XCTAssertEqual(edit.to, edit.from)
                    XCTAssertEqual(edit.text, String(key))
                    expected = expected.utf16Slice(0, caret) + String(key) + expected.utf16Slice(caret, expected.utf16.count)
                    caret += 1
                    file = try applying(projection.change(line: projection.lineIndex(at: edit.from), to: expected, edited: edit.from..<edit.to, in: file), to: file)
                    XCTAssertEqual(file.text("h"), expected)
                    XCTAssertEqual(file.blocks.map(\.type), ["heading", "paragraph"])
                    XCTAssertEqual(file.blocks.map(\.id), ["h", "p"])
                    XCTAssertEqual(file.block(id: "p"), below)
                }
            }
        }
    }

    func testTextEditFindsWhatChanged() throws {
        let projection = NoteEditorProjection(file: .new(blocks: [plain("a", "word word"), plain("b", "👍 two"), plain("c", "three")]))
        func edit(_ new: String, _ touched: Range<Int>, _ typed: Range<Int>? = nil) -> [String]? {
            projection.textEdit(touched: touched, typed: typed, newLength: new.utf16.count) { new.utf16Slice($0.lowerBound, $0.upperBound) }
                .map { ["\($0.from)", "\($0.to)", $0.text] }
        }
        XCTAssertNil(edit("word word\n👍 two\nthree", 0..<22), "Only attributes changed")
        XCTAssertEqual(edit("word\n👍 two\nthree", 0..<10, 0..<5), ["0", "5", ""], "The first of two equal words")
        XCTAssertEqual(edit("word\n👍 two\nthree", 0..<10, 5..<30), ["4", "9", ""], "A range that does not fit is not used")
        XCTAssertEqual(edit("word word\n👎 two\nthree", 0..<17), ["10", "12", "👎"], "No half of a character")
        XCTAssertEqual(edit("word word👍 two\nthree", 0..<17), ["9", "10", ""], "Two joined blocks")
        XCTAssertEqual(edit("word word\n👍 two\nthree\nfour", 0..<22), ["22", "22", "\nfour"])
    }

    func testMarksOffOnMixed() throws {
        let file = NoteFile.new(blocks: [
            NoteBlock(id: "a", type: "paragraph", content: .inline([styled("bold", .bold), .text(" plain")])),
            NoteBlock(id: "b", type: "heading", props: NoteJSONObject([("level", .number(.init(2)))]), content: .inline([styled("all", .bold)]))
        ])
        func state(_ selection: NoteSelection, _ id: String) -> NotesCommandSelection? { NoteEditing.states(in: file, selection: selection)[id] }
        XCTAssertEqual(state(range("a", 0, "a", 4), NotesCommandID.bold), .on)
        XCTAssertEqual(state(range("a", 0, "a", 6), NotesCommandID.bold), .mixed)
        XCTAssertEqual(state(range("a", 5, "a", 8), NotesCommandID.bold), .off)
        XCTAssertEqual(state(range("b", 3, "a", 2), NotesCommandID.bold), .mixed)   // Backwards.
        XCTAssertEqual(state(caret("a", 4), NotesCommandID.bold), .on)
        XCTAssertEqual(state(range("a", 0, "b", 1), NotesCommandID.heading2), .mixed)
        XCTAssertEqual(state(caret("b", 1), NotesCommandID.heading2), .on)
        XCTAssertEqual(state(caret("b", 1), NotesCommandID.heading1), .off)

        let on = try applying(NoteEditing.operations(for: NotesCommandID.bold, in: file, selection: range("a", 0, "b", 3)), to: file)
        XCTAssertEqual(on.block(id: "a")?.inlineItems, [styled("bold plain", .bold)])
        let off = try applying(NoteEditing.operations(for: NotesCommandID.bold, in: on, selection: range("a", 2, "a", 4)), to: on)
        XCTAssertEqual(off.block(id: "a")?.inlineItems, [styled("bo", .bold), .text("ld"), styled(" plain", .bold)])
        XCTAssertEqual(off.block(id: "b"), file.block(id: "b"))
    }

    func testMarkKeepsNestedItemsAndProtectedContent() throws {
        let file = try NoteDocumentCodec.decode(Data(Fixture.mixed.utf8))
        let next = try applying(NoteEditing.operations(for: NotesCommandID.italic, in: file, selection: range("m2", 0, "m2", 19)), to: file)
        XCTAssertEqual(next.block(id: "m2")?.children, file.block(id: "m2")?.children)
        XCTAssertEqual(next.text("m2"), file.text("m2"))
        guard case .inline(let items) = next.block(id: "m2")!.content, case .text(_, let styles) = items[0].kind else { return XCTFail() }
        XCTAssertEqual(styles.json["sparkle"], .number(.init(3)))
        XCTAssertTrue(styles[.italic])
        XCTAssertTrue(items.contains { $0.json.objectValue?["type"] == .string("mention") })
    }

    func testCodeHasNoOtherMarkAndNoLink() throws {
        let file = NoteFile.new(blocks: [NoteBlock(id: "a", type: "paragraph", content: .inline([styled("ab", .bold), .link(href: "https://example.com", content: [.text("cd")])]))])
        let next = try applying(NoteEditing.operations(for: NotesCommandID.code, in: file, selection: range("a", 0, "a", 4)), to: file)
        XCTAssertEqual(next.block(id: "a")?.inlineItems, [styled("ab", .code), .link(href: "https://example.com", content: [.text("cd")])])
    }

    func testBlockCommands() throws {
        let file = NoteFile.new(blocks: [Fixture.paragraph("a", "1", children: [Fixture.paragraph("a1", "2", type: "bulletListItem")]), Fixture.paragraph("b", "3")])
        func run(_ id: String, _ selection: NoteSelection, _ file: NoteFile) throws -> NoteFile { try applying(NoteEditing.operations(for: id, in: file, selection: selection), to: file) }
        let list = try run(NotesCommandID.checklist, range("a", 0, "b", 1), file)
        XCTAssertEqual(["a", "a1", "b"].map { list.block(id: $0)?.type }, ["checkListItem", "checkListItem", "checkListItem"])
        let back = try run(NotesCommandID.checklist, caret("b", 0), list)
        XCTAssertEqual(back.block(id: "b")?.type, "paragraph")
        let centered = try run(NotesCommandID.alignCenter, caret("a", 0), file)
        XCTAssertEqual(centered.block(id: "a")?.props["textAlignment"], .string("center"))
        XCTAssertEqual(centered.block(id: "a")?.children, file.block(id: "a")?.children)
        let level = try run(NotesCommandID.heading3, caret("b", 0), file)
        XCTAssertEqual(level.block(id: "b")?.props["level"]?.intValue, 3)
    }

    func testIndentAndOutdentKeepTheOrder() throws {
        let file = Fixture.note("1", "2", "3", "4")
        let indented = try applying(NoteEditing.operations(for: NotesCommandID.indent, in: file, selection: range("b2", 0, "b4", 0)), to: file)
        XCTAssertEqual(indented.block(id: "b1")?.children.map(\.id), ["b2", "b3", "b4"])
        XCTAssertEqual(NoteEditing.operations(for: NotesCommandID.indent, in: file, selection: caret("b1", 0)), [])
        let out = try applying(NoteEditing.operations(for: NotesCommandID.outdent, in: indented, selection: caret("b3", 0)), to: indented)
        XCTAssertEqual(out.allIDs, ["b1", "b2", "b3", "b4"])
        XCTAssertEqual(out.block(id: "b3")?.children.map(\.id), ["b4"])
        XCTAssertEqual(out.blocks.map(\.id), ["b1", "b3"])
    }

    func testLinks() throws {
        let file = Fixture.note("see example now")
        let linked = try applying(NoteEditing.linkOperations("https://example.com", in: file, selection: range("b1", 4, "b1", 11)), to: file)
        XCTAssertEqual(linked.block(id: "b1")?.inlineItems, [.text("see "), .link(href: "https://example.com", content: [.text("example")]), .text(" now")])
        XCTAssertEqual(NoteEditing.states(in: linked, selection: caret("b1", 6))[NotesCommandID.link], .on)
        XCTAssertEqual(NoteEditing.states(in: linked, selection: range("b1", 0, "b1", 6))[NotesCommandID.link], .mixed)
        let removed = try applying(NoteEditing.linkOperations(nil, in: linked, selection: caret("b1", 6)), to: linked)
        XCTAssertEqual(removed.block(id: "b1")?.inlineItems, [.text("see example now")])
        XCTAssertEqual(NoteEditing.normalizedLink(" example.com/a "), "https://example.com/a")
        XCTAssertEqual(NoteEditing.normalizedLink("mailto:a@example.com"), "mailto:a@example.com")
        for bad in ["", "javascript:alert(1)", "file:///etc", "two words.com", "word"] { XCTAssertNil(NoteEditing.normalizedLink(bad), bad) }
    }

    // MARK: projection

    private func edit(_ file: NoteFile, _ from: Int, _ to: Int, _ text: String, caret: Int? = nil) throws -> (file: NoteFile, caret: Int) {
        let edit = NoteEditorProjection(file: file).edit(from: from, to: to, text: text, caret: caret, in: file)
        return (try applying(edit.operations, to: file), edit.caret)
    }

    func testPositions() throws {
        let file = try NoteDocumentCodec.decode(Data(Fixture.mixed.utf8))
        let projection = NoteEditorProjection(file: file)
        XCTAssertEqual(projection.text.utf16.count, projection.length)
        for offset in 0...projection.length {
            let position = projection.position(at: offset)!
            XCTAssertEqual(projection.offset(of: position), offset)
        }
        XCTAssertEqual(projection.lines.map(\.isEditable), [true, true, true, false, false, false, true])
        let breaks = NoteEditorProjection(file: Fixture.note("a\nb"))
        XCTAssertEqual(breaks.text, "a\u{2028}b")
    }

    func testEmptyNoteStaysEmptyUntilTyping() throws {
        let file = NoteFile(envelope: .blockArray, blocks: [])
        XCTAssertEqual(NoteEditorProjection(file: file).text, "")
        let next = try edit(file, 0, 0, "Hi\nyou")
        XCTAssertEqual(next.file.texts, ["Hi", "you"])
        XCTAssertEqual(next.caret, 6)
    }

    func testReturnSplitsAndKeepsIDs() throws {
        let file = NoteFile.new(blocks: [Fixture.paragraph("a", "onetwo", type: "bulletListItem", children: [Fixture.paragraph("c", "child")])])
        let middle = try edit(file, 3, 3, "\n")
        XCTAssertEqual(middle.file.texts, ["one", "two", "child"])
        XCTAssertEqual(middle.file.allIDs, ["a", "op/1", "c"])
        XCTAssertEqual(middle.file.blocks[1].type, "bulletListItem")
        XCTAssertEqual(middle.caret, 4)
        let front = try edit(file, 0, 0, "\n")
        XCTAssertEqual(front.file.allIDs, ["op/0", "a", "c"])
        XCTAssertEqual(front.file.text("a"), "onetwo")
        let heading = NoteFile.new(blocks: [Fixture.paragraph("h", "Head", type: "heading")])
        XCTAssertEqual(try edit(heading, 4, 4, "\n").file.blocks[1].type, "paragraph")
        let empty = NoteFile.new(blocks: [Fixture.paragraph("e", "", type: "checkListItem")])
        XCTAssertEqual(try edit(empty, 0, 0, "\n").file.blocks.map(\.type), ["paragraph"])
        let code = NoteFile.new(blocks: [Fixture.paragraph("k", "ab", type: "codeBlock")])
        XCTAssertEqual(try edit(code, 1, 1, "\n").file.texts, ["a\nb"])
    }

    func testBackspaceAtTheStart() throws {
        let file = NoteFile.new(blocks: [Fixture.paragraph("a", "one"), Fixture.paragraph("b", "two", type: "heading")])
        let plain = try edit(file, 3, 4, "", caret: 4)
        XCTAssertEqual(plain.file.block(id: "b")?.type, "paragraph")
        XCTAssertEqual(plain.caret, 4)
        let joined = try edit(plain.file, 3, 4, "", caret: 4)
        XCTAssertEqual(joined.file.texts, ["onetwo"])
        XCTAssertEqual(joined.file.allIDs, ["a"])
        XCTAssertEqual(joined.caret, 3)
        // Forward delete joins at once.
        XCTAssertEqual(try edit(file, 3, 4, "", caret: 3).file.texts, ["onetwo"])
    }

    func testUnprotectedImageAndReadOnlyChildren() throws {
        let file = NoteFile.new(blocks: [Fixture.paragraph("a", "one"), NoteBlock(id: "i", type: "image", content: .absent), Fixture.paragraph("b", "two")])
        // one\n￼\ntwo
        XCTAssertEqual(try edit(file, 5, 6, "", caret: 6).file.allIDs, ["a", "b"])
        XCTAssertEqual(try edit(file, 5, 5, "x").file.texts, ["one", "<image>", "x", "two"])
        XCTAssertEqual(try edit(file, 5, 5, "x").caret, 7)
        XCTAssertEqual(try edit(file, 5, 5, "\n").file.texts, ["one", "<image>", "", "two"])
        XCTAssertEqual(try edit(file, 4, 4, "x").file.texts, ["one", "x", "<image>", "two"])
        XCTAssertEqual(try edit(file, 4, 5, "").file.allIDs, ["a", "b"])
        XCTAssertEqual(try edit(file, 2, 8, "-").file.texts, ["on-o"])
        XCTAssertEqual(try edit(file, 4, 7, "").file.texts, ["one", "wo"])
        XCTAssertEqual(try edit(file, 4, 7, "").file.allIDs, ["a", "b"])
        XCTAssertEqual(try edit(file, 0, 9, "").file.texts, [""])
        // An unknown block with children is not lost with one key.
        let unknown = NoteFile.new(blocks: [NoteBlock(id: "u", type: "odd", content: .absent, children: [Fixture.paragraph("c", "")]), Fixture.paragraph("b", "two")])
        XCTAssertEqual(try edit(unknown, 1, 2, "", caret: 2).file, unknown)
    }

    func testDeletionAcrossLevelsKeepsTheRest() throws {
        let file = NoteFile.new(blocks: [
            Fixture.paragraph("a", "one", children: [Fixture.paragraph("a1", "two")]),
            Fixture.paragraph("b", "three", children: [Fixture.paragraph("b1", "four"), Fixture.paragraph("b2", "five")]),
            Fixture.paragraph("c", "six")
        ])
        // one\ntwo\nthree\nfour\nfive\nsix, cut from tw|o to fo|ur
        let next = try edit(file, 6, 16, "+")
        XCTAssertEqual(next.file.texts, ["one", "tw+ur", "five", "six"])
        XCTAssertEqual(next.file.allIDs, ["a", "a1", "b2", "c"])
        XCTAssertEqual(next.file.block(id: "c"), file.block(id: "c"))
    }

    func testNativeChangeOfAPartOfACharacter() throws {
        // A backspace takes only the accent.
        let file = Fixture.note("xe\u{301}y")
        let projection = NoteEditorProjection(file: file)
        let next = try applying(projection.change(line: 0, to: "xey", in: file), to: file)
        XCTAssertEqual(next.text("b1"), "xey")
        let tone = try applying(NoteEditorProjection(file: Fixture.note("👋")).change(line: 0, to: "👋🏽", in: Fixture.note("👋")), to: Fixture.note("👋"))
        XCTAssertEqual(tone.text("b1"), "👋🏽")
    }

    func testPendingStyles() throws {
        let file = Fixture.note("ab")
        var bold = NoteStyles()
        bold[.bold] = true
        let next = try applying(NoteEditorProjection(file: file).change(line: 0, to: "aXb", styles: bold, in: file), to: file)
        XCTAssertEqual(next.block(id: "b1")?.inlineItems, [.text("a"), styled("X", .bold), .text("b")])
    }

    func testChangedLinesAreMinimal() throws {
        let file = Fixture.note("a", "b", "c")
        let next = try applying([replaceText("b2", 0, 1, "b", "B")], to: file)
        let change = NoteEditorProjection(file: next).changedLines(from: NoteEditorProjection(file: file))
        XCTAssertEqual(change?.old, 1..<2)
        XCTAssertEqual(change?.new, 1..<2)
        XCTAssertNil(NoteEditorProjection(file: file).changedLines(from: NoteEditorProjection(file: file)))
    }

    /// Random notes and edits. The text of the note is always the text that a plain text view would have.
    func testRandomEdits() throws {
        var seed: UInt64 = 7
        func random(_ limit: Int) -> Int { seed = seed &* 6364136223846793005 &+ 1442695040888963407; return Int((seed >> 33) % UInt64(max(1, limit))) }
        let words = ["", "a", "one two", "👩‍👩‍👧‍👦 x", "日本語", "e\u{301}", "🇩🇪🇫🇷"], inserts = ["", "x", "é", "你", "\n", "a\nb", "\n\n", "p\n\nq", "👋🏽"]
        for round in 0..<3_000 {
            var count = 0
            func blocks(_ depth: Int) -> [NoteBlock] {
                (0..<(1 + random(3))).map { _ in
                    count += 1
                    let id = "k\(count)"
                    return Fixture.paragraph(id, words[random(words.count)], type: ["paragraph", "bulletListItem", "heading", "quote"][random(4)],
                                             children: depth < 2 && random(3) == 0 ? blocks(depth + 1) : [])
                }
            }
            let file = NoteFile.new(blocks: blocks(0))
            let projection = NoteEditorProjection(file: file)
            let text = projection.text
            var from = random(projection.length + 1), to = min(projection.length, from + random(8))
            from = NoteTextBoundary.snap(from, in: text, forward: false)
            to = max(from, NoteTextBoundary.snap(to, in: text, forward: true))
            let insert = inserts[random(inserts.count)]
            let edit = projection.edit(from: from, to: to, text: insert, in: file)
            let next: NoteFile
            do { next = try applying(edit.operations, to: file) } catch { return XCTFail("round \(round): \(error) \(edit)") }
            let result = NoteEditorProjection(file: next)
            let line = projection.lines[projection.lineIndex(at: from)]
            if !(insert == "\n" && from == to && line.length == 0 && line.block.type != "paragraph") {
                XCTAssertEqual(Array(result.text.utf16), Array((text.utf16Slice(0, from) + insert + text.utf16Slice(to, text.utf16.count)).utf16), "round \(round)")
                XCTAssertEqual(edit.caret, from + insert.utf16.count)
            }
            // The text view gets the same text from the changed paragraphs alone.
            if let change = result.textChange(from: projection) {
                let inserted = (change.startsWithBreak ? "\n" : "") + change.lines.map { result.lines[$0].text + ($0 < result.lines.count - 1 ? "\n" : "") }.joined()
                XCTAssertEqual(Array((text.utf16Slice(0, change.from) + inserted + text.utf16Slice(change.to, text.utf16.count)).utf16), Array(result.text.utf16), "round \(round)")
            } else { XCTAssertEqual(result.text, text) }
            XCTAssertEqual(Set(next.allIDs).count, next.allIDs.count, "round \(round)")
            let first = projection.lineIndex(at: from), last = projection.lineIndex(at: to)
            for (index, line) in projection.lines.enumerated() where index < first || index > last {
                let after = next.block(id: line.blockID)
                XCTAssertEqual(after?.content, line.block.content, "round \(round)")
                XCTAssertEqual(after?.type, line.block.type)
            }
        }
    }
}
