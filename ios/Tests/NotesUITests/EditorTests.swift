#if canImport(UIKit)
import SwiftUI
import UIKit
import XCTest
@testable import NotesUI

/// E04, E19, E21: the real text view in a window, and what the note says afterwards.
@MainActor final class EditorTests: XCTestCase {
    private struct Bench {
        let session: NoteDocumentSession
        let controller: NoteEditorController
        let view: NoteTextView
        let commands: NoteEditorCommands
        let window: UIWindow
    }

    private func bench(_ blocks: [NoteBlock]) async -> Bench {
        let session = NoteDocumentSession(key: testKey, host: UIHost(.new(title: "Title", blocks: blocks)), drafts: UIDrafts())
        await session.load()
        let controller = NoteEditorController(session: session)
        let view = controller.makeView()
        let commands = NoteEditorCommands()
        controller.bind(commands)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 700))
        let owner = UIViewController()
        window.rootViewController = owner
        view.frame = window.bounds
        owner.view.addSubview(view)
        window.makeKeyAndVisible()
        controller.sync()
        view.layoutIfNeeded()
        return Bench(session: session, controller: controller, view: view, commands: commands, window: window)
    }

    private func check(_ bench: Bench, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertNotNil(bench.view.textLayoutManager, "TextKit 1", file: file, line: line)
        XCTAssertEqual(bench.view.textStorage.string, NoteEditorProjection(file: bench.session.file).text, file: file, line: line)
        XCTAssertEqual(bench.controller.projection.text, bench.view.textStorage.string, file: file, line: line)
    }

    /// The way of a key press.
    private func type(_ text: String, _ bench: Bench) {
        let range = bench.view.selectedRange
        if bench.controller.textView(bench.view, shouldChangeTextIn: range, replacementText: text) { bench.view.insertText(text) }
    }

    func testStandaloneBindingAndAccessoryLifecycle() async throws {
        let b = await bench([paragraph("a", "text")])
        let commands = NoteEditorCommands()
        let strip = UIView()
        var attached = false
        let editor = NoteTextEditor(session: b.session, isEditable: true, commands: commands,
                                    inputAccessoryView: strip, onResponderChange: { attached = $0 != nil })
        let host = UIHostingController(rootView: editor)
        b.window.rootViewController = host
        host.view.layoutIfNeeded()
        let view = try XCTUnwrap(commands.responder)
        XCTAssertTrue(attached)
        XCTAssertTrue(view.inputAccessoryView === strip)
        view.selectedRange = NSRange(location: 0, length: 0)
        commands.perform(NotesCommandID.bold)
        XCTAssertEqual(commands.pendingStyles?[.bold], true)
        let panel = UIView()
        commands.setInputView(panel)
        XCTAssertTrue(view.inputView === panel)
        commands.setInputView(nil)
        XCTAssertNil(view.inputView)
        host.view.removeFromSuperview()
        XCTAssertFalse(attached)
    }

    func testPanelSelectionAndFocus() async throws {
        let b = await bench([paragraph("a", "a🌱b"), paragraph("b", "end")])
        b.commands.focus()
        let focus = b.view.isFirstResponder
        let range = NSRange(location: 1, length: 5)
        b.view.selectedRange = range
        let saved = try XCTUnwrap(b.commands.captureSelection())
        XCTAssertEqual(saved.wasFirstResponder, focus)
        b.commands.resignFocus()
        XCTAssertFalse(b.view.isFirstResponder)
        b.view.selectedRange = NSRange(location: 0, length: 0)
        XCTAssertTrue(b.commands.restoreSelection(saved))
        XCTAssertEqual(b.view.selectedRange, range)
        XCTAssertEqual(b.session.selection, saved.selection)
        XCTAssertEqual(b.view.isFirstResponder, focus)
        b.session.composition.setComposing(true)
        XCTAssertNil(b.commands.captureSelection())
        XCTAssertFalse(b.commands.restoreSelection(saved))
        b.session.composition.setComposing(false)
        b.commands.perform(NotesCommandID.bold)
        XCTAssertFalse(b.commands.restoreSelection(saved))
        let other = await bench([paragraph("a", "a🌱b"), paragraph("b", "end")])
        XCTAssertFalse(other.commands.restoreSelection(saved))
    }

    func testPanelCanReturnToConfirmedInsertionInEmptyBody() async throws {
        let b = await bench([])
        let saved = try XCTUnwrap(b.commands.captureSelection())
        XCTAssertNil(saved.selection)
        XCTAssertTrue(b.commands.restoreSelection(saved))
        b.commands.insert([paragraph("new", "added")])
        let target = NoteSelection(caret: .init(blockID: "new", utf16Offset: 5))
        XCTAssertFalse(b.commands.restoreSelection(saved))
        XCTAssertTrue(b.commands.restoreSelection(saved, afterEdit: target, revision: b.session.revision))
        XCTAssertEqual(b.session.selection, target)
        XCTAssertEqual(b.view.selectedRange, NSRange(location: 5, length: 0))
    }

    func testCommandsDetachOnReplacementAndEnd() async {
        let b = await bench([paragraph("a", "one")])
        let next = NoteEditorCommands()
        b.controller.bind(next)
        XCTAssertNil(b.commands.responder)
        XCTAssertTrue(next.responder === b.view)
        b.controller.end()
        XCTAssertNil(next.responder)
    }

    func testKeyboardMustOverlapEditorWindow() {
        let bounds = CGRect(x: 0, y: 0, width: 320, height: 600)
        XCTAssertTrue(NoteDetailView.hasKeyboard(CGRect(x: 0, y: 350, width: 320, height: 250), in: bounds))
        XCTAssertFalse(NoteDetailView.hasKeyboard(CGRect(x: 0, y: 600, width: 320, height: 250), in: bounds))
        XCTAssertFalse(NoteDetailView.hasKeyboard(CGRect(x: 400, y: 350, width: 320, height: 250), in: bounds))
        XCTAssertFalse(NoteDetailView.hasKeyboard(CGRect(x: 0, y: 550, width: 320, height: 50), in: bounds))
    }

    func testStaysOnTextKit2AndReadsBack() async {
        let bench = await bench([paragraph("a", "one"), paragraph("b", "two", type: "heading")])
        check(bench)
        bench.view.selectedRange = NSRange(location: 3, length: 0)
        type("X", bench)
        XCTAssertEqual(bench.session.file.block(id: "a")?.plainText, "oneX")
        check(bench)
        type("\n", bench)
        XCTAssertEqual(bench.session.file.blocks.count, 3)
        XCTAssertEqual(bench.view.selectedRange, NSRange(location: 5, length: 0))
        check(bench)
        type("👩‍👩‍👧‍👦", bench)
        XCTAssertEqual(bench.session.file.blocks[1].plainText, "👩‍👩‍👧‍👦")
        check(bench)
    }

    func testFormatKeepsSelectionAndFocus() async {
        let bench = await bench([paragraph("a", "one two"), paragraph("b", "three")])
        let hadFocus = bench.view.becomeFirstResponder()
        bench.view.selectedRange = NSRange(location: 4, length: 3)
        bench.commands.perform(NotesCommandID.bold)
        XCTAssertEqual(bench.view.selectedRange, NSRange(location: 4, length: 3))
        XCTAssertEqual(bench.view.isFirstResponder, hadFocus)
        XCTAssertEqual(NoteEditing.states(in: bench.session.file, selection: bench.session.selection)[NotesCommandID.bold], .on)
        let font = bench.view.textStorage.attribute(.font, at: 5, effectiveRange: nil) as? UIFont
        XCTAssertEqual(font?.fontDescriptor.symbolicTraits.contains(.traitBold), true)
        check(bench)
        bench.commands.perform(NotesCommandID.bulleted)
        XCTAssertEqual(bench.session.file.block(id: "a")?.type, "bulletListItem")
        XCTAssertEqual(bench.view.selectedRange, NSRange(location: 4, length: 3))
        check(bench)
        bench.commands.perform(NotesCommandID.undo)
        bench.commands.perform(NotesCommandID.undo)
        XCTAssertEqual(bench.session.file.block(id: "a")?.inlineItems, [.text("one two")])
        check(bench)
        let plain = bench.view.textStorage.attribute(.font, at: 5, effectiveRange: nil) as? UIFont
        XCTAssertEqual(plain?.fontDescriptor.symbolicTraits.contains(.traitBold), false, "The view shows the undo at once")
        XCTAssertEqual(bench.view.selectedRange, NSRange(location: 4, length: 3))
    }

    /// One key at a time. The next paragraph keeps its id, its kind and its content.
    func testTypingInAHeadingLeavesTheNextParagraphAlone() async {
        let heading = NoteBlock(id: "h", type: "heading", props: NoteJSONObject([("level", .number(.init(1)))]), content: .inline([.text("Alpha Field Log")]))
        let below = paragraph("p", "记录今日进度 🚀")
        for isWide in [false, true] {
            for at in [0, 5, 15] {
                let bench = await bench([heading, below])
                bench.view.selectedRange = NSRange(location: at, length: 0)
                var expected = "Alpha Field Log", caret = at
                for key in " E2EOK" {
                    if isWide {
                        // One edit with new attributes up to the next paragraph, as the text view makes it for some keys.
                        XCTAssertTrue(bench.controller.textView(bench.view, shouldChangeTextIn: bench.view.selectedRange, replacementText: String(key)))
                        let storage = bench.view.textStorage
                        storage.beginEditing()
                        storage.replaceCharacters(in: NSRange(location: caret, length: 0), with: String(key))
                        storage.addAttribute(.kern, value: 0, range: NSRange(location: 0, length: expected.utf16.count + 2))
                        storage.endEditing()
                        bench.view.selectedRange = NSRange(location: caret + 1, length: 0)
                        bench.controller.textViewDidChange(bench.view)
                    } else {
                        type(String(key), bench)
                    }
                    expected.insert(key, at: expected.index(expected.startIndex, offsetBy: caret))
                    caret += 1
                    XCTAssertEqual(bench.session.file.blocks.map(\.id), ["h", "p"])
                    XCTAssertEqual(bench.session.file.blocks.map(\.type), ["heading", "paragraph"])
                    XCTAssertEqual(bench.session.file.block(id: "h")?.plainText, expected)
                    XCTAssertEqual(bench.session.file.block(id: "p"), below)
                    XCTAssertEqual(bench.view.selectedRange, NSRange(location: caret, length: 0))
                    check(bench)
                }
            }
        }
    }

    func testFocusAtTheStartEnablesTheCommands() async {
        let bench = await bench([paragraph("a", "one"), paragraph("b", "two")])
        XCTAssertNil(bench.session.selection)
        XCTAssertTrue(bench.view.becomeFirstResponder())
        XCTAssertEqual(bench.view.selectedRange, NSRange(location: 0, length: 0))
        XCTAssertEqual(bench.session.selection, NoteSelection(caret: NoteTextPosition(blockID: "a", utf16Offset: 0)))
        bench.commands.perform(NotesCommandID.heading1)
        XCTAssertEqual(bench.session.file.block(id: "a")?.type, "heading")
        XCTAssertEqual(bench.session.file.block(id: "b"), paragraph("b", "two"))
        check(bench)
    }

    func testMarksForTheNextLetter() async {
        let bench = await bench([paragraph("a", "one")])
        bench.view.selectedRange = NSRange(location: 3, length: 0)
        bench.commands.perform(NotesCommandID.italic)
        XCTAssertEqual(bench.commands.pendingStyles?[.italic], true)
        type("X", bench)
        guard case .text(let text, let styles)? = bench.session.file.block(id: "a")?.inlineItems?.last?.kind else { return XCTFail() }
        XCTAssertEqual(text, "X")
        XCTAssertTrue(styles[.italic])
        check(bench)
    }

    func testReadOnlyDuringCompositionDiscardsMarkedTextAndQueuedEdits() async {
        let b = await bench([paragraph("a", "one")])
        let original = b.session.file, revision = b.session.revision
        XCTAssertTrue(b.view.becomeFirstResponder())
        b.view.selectedRange = NSRange(location: 1, length: 1)
        b.view.setMarkedText("你", selectedRange: NSRange(location: 1, length: 0))
        XCTAssertNotNil(b.view.markedTextRange)
        XCTAssertTrue(b.session.composition.isComposing)
        b.commands.perform(NotesCommandID.heading2)
        b.controller.updateLook(theme: NotesTheme(), strings: NotesStrings(), isEditable: false)
        XCTAssertTrue(b.session.isEditable)
        XCTAssertNil(b.view.markedTextRange)
        XCTAssertFalse(b.session.composition.isComposing)
        XCTAssertFalse(b.controller.willCompose())
        XCTAssertFalse(b.controller.textView(b.view, shouldChangeTextIn: b.view.selectedRange, replacementText: "字"))
        b.view.setMarkedText("字", selectedRange: NSRange(location: 1, length: 0))
        b.view.unmarkText()
        XCTAssertFalse(b.session.composition.isComposing)
        XCTAssertNil(b.view.markedTextRange)
        XCTAssertEqual(b.session.file, original)
        XCTAssertEqual(b.session.revision, revision)
        check(b)
        // A native service may write directly without consulting the delegate.
        b.view.textStorage.replaceCharacters(in: NSRange(location: 0, length: 1), with: "X")
        b.controller.textViewDidChange(b.view)
        XCTAssertEqual(b.session.file, original)
        XCTAssertEqual(b.session.revision, revision)
        check(b)
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }
        XCTAssertFalse(b.view.isEditable)
    }

    func testPendingKeyboardDismissalDoesNotDisableReboundEditor() async {
        let b = await bench([paragraph("a", "one")])
        let next = await bench([paragraph("b", "two")])
        b.window.makeKeyAndVisible()
        XCTAssertTrue(b.view.becomeFirstResponder())
        b.controller.updateLook(theme: NotesTheme(), strings: NotesStrings(), isEditable: false)
        b.controller.rebind(next.session)
        b.controller.updateLook(theme: NotesTheme(), strings: NotesStrings(), isEditable: true)
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }
        XCTAssertTrue(b.view.isEditable)
        b.view.selectedRange = NSRange(location: 3, length: 0)
        type("!", b)
        XCTAssertEqual(next.session.file.block(id: "b")?.plainText, "two!")
        XCTAssertEqual(b.session.file.block(id: "a")?.plainText, "one")
    }

    func testCompositionIsNotSavedOrOverwritten() async throws {
        let bench = await bench([paragraph("a", "one"), paragraph("b", "two")])
        _ = bench.view.becomeFirstResponder()
        bench.view.selectedRange = NSRange(location: 3, length: 0)
        bench.view.setMarkedText("ni", selectedRange: NSRange(location: 2, length: 0))
        try XCTSkipIf(bench.view.markedTextRange == nil, "This test host has no text input session")
        XCTAssertTrue(bench.session.composition.isComposing)
        XCTAssertEqual(bench.session.file.block(id: "a")?.plainText, "one")
        bench.commands.perform(NotesCommandID.heading2)   // Waits.
        XCTAssertEqual(bench.session.file.block(id: "a")?.type, "paragraph")
        bench.view.setMarkedText("你", selectedRange: NSRange(location: 1, length: 0))
        bench.view.unmarkText()
        XCTAssertFalse(bench.session.composition.isComposing)
        XCTAssertEqual(bench.session.file.block(id: "a")?.plainText, "one你")
        XCTAssertEqual(bench.session.file.block(id: "a")?.type, "heading")
        check(bench)
    }

    func testChangeFromElsewhereKeepsTheCaretAtItsWord() async throws {
        let bench = await bench([paragraph("a", "one"), paragraph("b", "two")])
        bench.view.selectedRange = NSRange(location: 5, length: 0)
        try bench.session.apply([.insert(place: .start, blocks: [paragraph("n", "new line")])])
        bench.controller.syncWhenSettled()
        XCTAssertEqual(bench.view.selectedRange, NSRange(location: 14, length: 0))
        check(bench)
        try bench.session.apply([.remove(ids: ["b"])])
        bench.controller.syncWhenSettled()
        check(bench)
        bench.commands.perform(NotesCommandID.undo)
        check(bench)
    }

    func testNewWidthKeepsTextAndSelection() async {
        let bench = await bench([paragraph("a", String(repeating: "word ", count: 60)), paragraph("b", "two")])
        bench.view.selectedRange = NSRange(location: 20, length: 7)
        for width in [844.0, 320.0, 390.0] {
            bench.view.frame.size.width = width
            bench.view.layoutIfNeeded()
            XCTAssertEqual(bench.view.selectedRange, NSRange(location: 20, length: 7))
        }
        check(bench)
    }

    func testDeletingTheFirstOfTwoEqualWords() async {
        var bold = NoteStyles()
        bold[.bold] = true
        let bench = await bench([NoteBlock(id: "a", type: "paragraph", content: .inline([.text("word "), .text("word", styles: bold)]))])
        bench.view.selectedRange = NSRange(location: 0, length: 5)
        if bench.controller.textView(bench.view, shouldChangeTextIn: bench.view.selectedRange, replacementText: "") { bench.view.deleteBackward() }
        XCTAssertEqual(bench.session.file.block(id: "a")?.inlineItems, [.text("word", styles: bold)])
        check(bench)
    }

    /// The same view gets another note with the same revision, as when an app keeps one editor.
    func testAnotherNoteInTheSameView() async throws {
        let bench = await bench([paragraph("a", "one")])
        bench.view.selectedRange = NSRange(location: 3, length: 0)
        type("X", bench)
        let otherKey = NoteDocumentKey(scope: NoteScope(accountID: "acct-beta", workspaceID: "main"), documentID: "1")
        let other = NoteDocumentSession(key: otherKey, host: UIHost(.new(blocks: [paragraph("a", "other")])), drafts: UIDrafts())
        await other.load()
        try other.apply([.replaceText(id: "a", cell: nil, from: 5, to: 5, expect: "", text: "!")])
        XCTAssertEqual(other.revision, bench.session.revision)
        bench.controller.rebind(other)
        XCTAssertEqual(bench.view.textStorage.string, "other!")
        bench.view.selectedRange = NSRange(location: 6, length: 0)
        if bench.controller.textView(bench.view, shouldChangeTextIn: bench.view.selectedRange, replacementText: "?") { bench.view.insertText("?") }
        XCTAssertEqual(other.file.block(id: "a")?.plainText, "other!?")
        XCTAssertEqual(bench.session.file.block(id: "a")?.plainText, "oneX")
    }

    func testShorterEditorKeepsTheSelectedWordAboveTheFormatPanel() async throws {
        let bench = await bench((0..<25).map { paragraph("p\($0)", "Selected word") })
        let view = bench.view
        view.insets = UIEdgeInsets(top: 160, left: 12, bottom: 24, right: 12)
        view.layoutIfNeeded()
        XCTAssertTrue(view.becomeFirstResponder())
        let word = NSRange(location: 0, length: 8)
        view.selectedRange = word
        view.layoutIfNeeded()
        view.frame.size.height = 120
        view.layoutIfNeeded()
        let rect = view.firstRect(for: try XCTUnwrap(view.selectedTextRange))
        XCTAssertLessThanOrEqual(rect.maxY, view.bounds.maxY - view.adjustedContentInset.bottom + 1)
        XCTAssertGreaterThanOrEqual(rect.minY, view.bounds.minY + view.adjustedContentInset.top - 1)
        XCTAssertEqual(view.selectedRange, word)
        XCTAssertTrue(view.isFirstResponder)
    }

    func testShorterEditorDoesNotJumpToAnOffscreenSelection() async throws {
        let bench = await bench((0..<100).map { paragraph("p\($0)", "Word number \($0)") })
        let view = bench.view
        XCTAssertTrue(view.becomeFirstResponder())
        view.selectedRange = NSRange(location: view.textStorage.length - 2, length: 1)
        view.layoutIfNeeded()
        view.setContentOffset(CGPoint(x: 0, y: -view.adjustedContentInset.top), animated: false)
        view.layoutIfNeeded()
        let rect = view.firstRect(for: try XCTUnwrap(view.selectedTextRange))
        XCTAssertGreaterThan(rect.minY, view.bounds.maxY)
        view.frame.size.height = 180
        view.layoutIfNeeded()
        XCTAssertEqual(view.contentOffset.y + view.adjustedContentInset.top, 0, accuracy: 1)
    }

    func testNewWidthKeepsTheFirstVisibleLine() async {
        await checkReadingPosition(topInset: nil)
        await checkReadingPosition(topInset: 0)
        await checkReadingPosition(topInset: 59)
    }

    private func checkReadingPosition(topInset: CGFloat?) async {
        let bench = await bench((0..<120).map { paragraph("p\($0)", "Line \($0) " + String(repeating: "word ", count: 20)) })
        if let topInset {
            bench.view.contentInsetAdjustmentBehavior = .never
            bench.view.contentInset.top = topInset
        }
        bench.view.layoutIfNeeded()
        let initialInset = bench.view.adjustedContentInset.top
        func firstLine() -> Int? {
            guard let layout = bench.view.textLayoutManager, let content = layout.textContentManager,
                  let fragment = layout.textLayoutFragment(for: CGPoint(x: 0, y: bench.view.contentOffset.y + bench.view.adjustedContentInset.top - bench.view.textContainerInset.top)) else { return nil }
            return bench.controller.projection.lineIndex(at: content.offset(from: content.documentRange.location, to: fragment.rangeInElement.location))
        }
        bench.view.contentOffset = CGPoint(x: 0, y: 2_000 - initialInset)
        bench.view.layoutIfNeeded()
        let before = firstLine()
        XCTAssertNotNil(before)
        XCTAssertGreaterThan(before ?? 0, 3)
        for (step, width) in [844.0, 390.0, 844.0, 320.0, 390.0, 844.0, 390.0].enumerated() {
            bench.view.frame.size.width = width
            bench.view.layoutIfNeeded()
            XCTAssertEqual(Double(firstLine() ?? -9), Double(before ?? 0), accuracy: 1, "step \(step) width \(width) inset \(initialInset)")
        }
    }

    func testLeavingTheTitleDoesNotWriteTheNameOfTheList() async {
        let session = NoteDocumentSession(key: testKey, host: UIHost(.new(blocks: [paragraph("a", "one")])), drafts: UIDrafts())
        await session.load()
        let revision = session.revision
        let coordinator = NoteTitleField.Coordinator()
        let view = UITextView(usingTextLayoutManager: true)
        coordinator.session = session
        coordinator.shown = "From the list"
        view.text = "From the list"
        coordinator.textViewDidEndEditing(view)
        XCTAssertEqual(session.revision, revision)
        XCTAssertNil(session.file.title)
        view.text = "New"
        coordinator.textViewDidChange(view)
        XCTAssertEqual(session.file.title, "New")
    }

    func testMarkerStandsBeforeTheText() async {
        let bench = await bench([paragraph("a", "one", type: "bulletListItem"), paragraph("b", "two", type: "checkListItem"), paragraph("c", "אחת", type: "bulletListItem")])
        guard let layout = bench.view.textLayoutManager, let content = layout.textContentManager else { return XCTFail() }
        layout.ensureLayout(for: content.documentRange)
        var count = 0
        layout.enumerateTextLayoutFragments(from: content.documentRange.location, options: [.ensuresLayout]) { fragment in
            guard let line = fragment.textLineFragments.first else { return true }
            let left = fragment.layoutFragmentFrame.minX + line.typographicBounds.minX, right = fragment.layoutFragmentFrame.minX + line.typographicBounds.maxX
            let width = bench.view.textContainer.size.width, isRightToLeft = count == 2
            let marker = NoteLayoutFragment.markerX(width: 12, indent: NoteTextRenderer.bodyIndent, isRightToLeft: isRightToLeft, containerWidth: width)
            if isRightToLeft { XCTAssertGreaterThanOrEqual(marker, right) } else { XCTAssertLessThanOrEqual(marker + 12, left) }
            XCTAssertGreaterThanOrEqual(marker, 0)
            XCTAssertLessThanOrEqual(fragment.layoutFragmentFrame.minX + fragment.renderingSurfaceBounds.minX, 0.5, "The marker is not cut")
            count += 1
            return true
        }
        XCTAssertEqual(count, 3)
    }

    func testReadOnlyNoteTakesNoKey() async throws {
        let host = UIHost(.new(blocks: [paragraph("a", "one")]))
        let session = NoteDocumentSession(key: testKey, host: host, drafts: UIDrafts())
        let controller = NoteEditorController(session: session)
        let view = controller.makeView()
        XCTAssertFalse(controller.textView(view, shouldChangeTextIn: NSRange(location: 0, length: 0), replacementText: "x"))
        await session.load()
        controller.sync()
        XCTAssertTrue(controller.textView(view, shouldChangeTextIn: NSRange(location: 0, length: 0), replacementText: "x"))
    }

    func testTitleMetricsSayWhenTheTitleLeft() async {
        let bench = await bench((0..<80).map { paragraph("p\($0)", "Line \($0)") })
        var metrics: [NotesTitleMetrics] = []
        bench.controller.onTitleMetrics = { metrics.append($0) }
        bench.controller.setHeader(AnyView(Text(verbatim: "Title").font(.largeTitle).frame(height: 80)), insets: .zero)
        bench.view.layoutIfNeeded()
        for _ in 0..<200 {
            if metrics.last?.isTitleHidden == false { break }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(metrics.last?.isTitleHidden, false)
        bench.view.contentOffset = CGPoint(x: 0, y: 400)
        bench.view.layoutIfNeeded()
        for _ in 0..<200 {
            if metrics.last?.isTitleHidden == true { break }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(metrics.last?.isTitleHidden, true)
        XCTAssertGreaterThan(bench.view.textContainerInset.top, 79)
    }

    func testProtectedSelectionCopyCutPasteBackspaceAndComposition() async throws {
        let b = await bench([paragraph("a", "one"), paragraph("p", "keep"), paragraph("b", "two", type: "heading")])
        b.session.blockProtection = .init(ids: ["p"])
        b.controller.sync()
        b.commands.focus()
        let original = b.session.file, revision = b.session.revision
        var announcements: [String] = []
        b.controller.announce = { announcements.append($0) }
        b.view.selectedRange = NSRange(location: 4, length: 4)
        XCTAssertEqual(b.view.text(in: try XCTUnwrap(b.view.selectedTextRange)), "keep")
        XCTAssertTrue(b.view.canPerformAction(#selector(UIResponderStandardEditActions.copy(_:)), withSender: nil))
        b.view.cut(nil)
        XCTAssertEqual(b.view.selectedRange, NSRange(location: 4, length: 4))
        XCTAssertEqual(announcements, [NotesStrings().protectedBlock])

        let across = NSRange(location: 2, length: 8)
        b.view.selectedRange = across
        for replacement in ["", "replace", "paste\ntext"] {
            XCTAssertFalse(b.controller.textView(b.view, shouldChangeTextIn: across, replacementText: replacement))
            XCTAssertEqual(b.view.selectedRange, across)
        }
        b.view.setMarkedText("x", selectedRange: NSRange(location: 1, length: 0))
        XCTAssertNil(b.view.markedTextRange)
        XCTAssertEqual(b.view.selectedRange, across)
        b.view.selectedRange = NSRange(location: 9, length: 0)
        XCTAssertFalse(b.controller.textView(b.view, shouldChangeTextIn: NSRange(location: 8, length: 1), replacementText: ""))
        XCTAssertEqual(b.view.selectedRange, NSRange(location: 9, length: 0))
        XCTAssertEqual(b.session.file, original)
        XCTAssertEqual(b.session.revision, revision)
        XCTAssertEqual(announcements.count, 6)
        XCTAssertFalse(b.view.textDragInteraction?.isEnabled == true)
        check(b)
    }

    func testUnannouncedNativeReplacementIsRolledBack() async {
        let b = await bench([paragraph("a", "one"), paragraph("p", "keep"), paragraph("b", "two")])
        b.session.blockProtection = .init(ids: ["p"])
        b.controller.sync()
        var announcements: [String] = []
        b.controller.announce = { announcements.append($0) }
        let original = b.session.file
        for range in [NSRange(location: 4, length: 4), NSRange(location: 1, length: 9)] {
            b.view.textStorage.replaceCharacters(in: range, with: "correction")
            b.controller.textViewDidChange(b.view)
            XCTAssertEqual(b.session.file, original)
            XCTAssertFalse(b.session.canUndo)
            check(b)
        }
        XCTAssertEqual(announcements, Array(repeating: NotesStrings().protectedBlock, count: 2))
    }

    func testProtectedBlocksAndLongNotes() async {
        let unknown = NoteBlock(json: .object(NoteJSONObject([("id", .string("u")), ("type", .string("futureChart")), ("payload", .number(.init(literal: "1.0")))])))
        let blocks = [paragraph("a", "one"), unknown, NoteEditing.divider()] + (0..<1_000).map { paragraph("p\($0)", "Line \($0)") }
        let bench = await bench(blocks)
        check(bench)
        bench.view.selectedRange = NSRange(location: 0, length: 0)
        var times: [Double] = []
        for _ in 0..<60 {
            let start = ContinuousClock.now
            type("x", bench)
            bench.view.layoutIfNeeded()
            let time = start.duration(to: .now)
            times.append(Double(time.components.attoseconds) / 1e15 + Double(time.components.seconds) * 1e3)
        }
        times.sort()
        print("E10 simulator | 1,000 blocks, key to layout | n=60 | p50=\(times[30]) ms | p95=\(times[56]) ms")
        XCTAssertEqual(bench.session.file.block(id: "u"), unknown)
        check(bench)
    }
}
#endif
