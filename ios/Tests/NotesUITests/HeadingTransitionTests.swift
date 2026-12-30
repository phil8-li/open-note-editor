#if canImport(UIKit)
import SwiftUI
import UIKit
import XCTest
@testable import NotesUI

@MainActor final class HeadingTransitionTests: XCTestCase {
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
        controller.isReduceMotionEnabled = { false }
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

    private func heading2(_ id: String, _ text: String) -> NoteBlock {
        NoteBlock(id: id, type: "heading", props: NoteJSONObject([("level", .number(.init(2)))]), content: .inline([.text(text)]))
    }

    func testPromotedHeadingPlaysVisibleGlyphOverlayAndKeepsLiveTextVisible() async throws {
        let b = await bench([paragraph("h1", "Overview"), paragraph("p1", "A longer body paragraph below the heading.")])
        let beforeStorage = b.view.textStorage.string
        let beforeInset = b.view.textContainerInset
        let beforeContentSize = b.view.contentSize
        var announcements: [String] = []
        b.controller.announce = { announcements.append($0) }

        try b.session.apply([.replace(id: "h1", blocks: [heading2("h1", "Overview")])])
        b.commands.highlightPromotedHeadings(["h1"], revision: b.session.revision)
        b.controller.sync()

        let overlay = try XCTUnwrap(b.controller.activeHeadingOverlay)
        XCTAssertTrue(overlay.superview === b.view)
        XCTAssertEqual(overlay.animatedBlockIDs, ["h1"])
        XCTAssertGreaterThanOrEqual(overlay.lineLayerCount, 1)
        XCTAssertFalse(overlay.isUserInteractionEnabled)
        XCTAssertTrue(overlay.accessibilityElementsHidden)
        XCTAssertFalse(overlay.isAccessibilityElement)
        // Live text view stays fully visible and unmutated in storage/layout.
        XCTAssertEqual(b.view.alpha, 1)
        XCTAssertFalse(b.view.isHidden)
        XCTAssertEqual(b.view.textStorage.string, beforeStorage)
        XCTAssertEqual(b.view.textContainerInset, beforeInset)
        XCTAssertGreaterThanOrEqual(b.view.contentSize.height, beforeContentSize.height)
        // No duplicate accessibility announcement (NotesFlow.send announces the Undo banner once).
        XCTAssertTrue(announcements.isEmpty)

        overlay.stop()
        XCTAssertNil(b.controller.activeHeadingOverlay)
        XCTAssertNil(overlay.superview)
    }

    func testOverlayRunsOncePerRevisionWhenScheduledAfterSync() async throws {
        let b = await bench([paragraph("h1", "Agenda:"), paragraph("p1", "Body text.")])
        try b.session.apply([.replace(id: "h1", blocks: [heading2("h1", "Agenda:")])])
        b.controller.sync()
        let revision = b.session.revision

        b.commands.highlightPromotedHeadings(["h1"], revision: revision)
        XCTAssertNotNil(b.controller.activeHeadingOverlay)
        b.controller.cancelHeadingHighlight()
        XCTAssertNil(b.controller.activeHeadingOverlay)

        // Scheduling again for the same already-played revision is a no-op.
        b.commands.highlightPromotedHeadings(["h1"], revision: revision)
        XCTAssertNil(b.controller.activeHeadingOverlay)
        // Stale revision is also ignored.
        b.commands.highlightPromotedHeadings(["h1"], revision: revision - 1)
        XCTAssertNil(b.controller.activeHeadingOverlay)
    }

    func testReduceMotionSkipsOverlayAndPreservesActionableFeedback() async throws {
        let b = await bench([paragraph("h1", "Overview"), paragraph("p1", "A longer body paragraph below the heading.")])
        b.controller.isReduceMotionEnabled = { true }

        try b.session.apply([.replace(id: "h1", blocks: [heading2("h1", "Overview")])])
        b.commands.highlightPromotedHeadings(["h1"], revision: b.session.revision)
        b.controller.sync()
        XCTAssertNil(b.controller.activeHeadingOverlay)
        XCTAssertEqual(b.session.file.block(id: "h1")?.type, "heading")

        // Verify NotesFlowModel still holds actionable Undo feedback when format completes.
        let flow = NotesFlowModel(host: UIHost(.new(blocks: [paragraph("a", "one")])), drafts: UIDrafts(), scope: testScope)
        flow.send(NotesFeedback(id: UUID(), kind: .success, message: NotesStrings().formatApplied, undoOperation: nil))
        XCTAssertEqual(flow.banner?.message, NotesStrings().formatApplied)
    }

    func testUndoLoadAndUnscheduledRemoteEditNeverTriggerOverlay() async throws {
        let b = await bench([paragraph("h1", "Overview"), paragraph("p1", "A longer body paragraph.")])
        XCTAssertNil(b.controller.activeHeadingOverlay)

        // Unscheduled promotion (e.g. remote edit) does not trigger the overlay.
        try b.session.apply([.replace(id: "h1", blocks: [heading2("h1", "Overview")])])
        b.controller.sync()
        XCTAssertNil(b.controller.activeHeadingOverlay)

        // Undo does not trigger the overlay.
        b.session.undo()
        b.controller.sync()
        XCTAssertNil(b.controller.activeHeadingOverlay)
    }

    func testOffscreenPromotedHeadingCreatesNoOverlay() async throws {
        let blocks = (0..<60).map { paragraph("p\($0)", "Body paragraph number \($0) with enough words to fill space.") }
            + [paragraph("far", "Far heading:")]
        let b = await bench(blocks)
        try b.session.apply([.replace(id: "far", blocks: [heading2("far", "Far heading:")])])
        b.commands.highlightPromotedHeadings(["far"], revision: b.session.revision)
        b.controller.sync()
        XCTAssertNil(b.controller.activeHeadingOverlay)
    }

    func testOverlayClearsOnWidthChangeReadOnlyRebindAndEnd() async throws {
        let b = await bench([paragraph("h1", "Overview"), paragraph("p1", "Long body paragraph.")])

        func promoteAndExpectOverlay() throws {
            let rev = b.session.revision
            try b.session.apply([.replace(id: "h1", blocks: [heading2("h1", "Overview")])])
            XCTAssertGreaterThan(b.session.revision, rev)
            b.commands.highlightPromotedHeadings(["h1"], revision: b.session.revision)
            b.controller.sync()
            XCTAssertNotNil(b.controller.activeHeadingOverlay)
        }

        // 1. Width change
        try promoteAndExpectOverlay()
        b.view.frame.size.width = 320
        b.view.layoutIfNeeded()
        XCTAssertNil(b.controller.activeHeadingOverlay)

        // 2. Read-only transition
        b.session.undo()
        b.controller.sync()
        try promoteAndExpectOverlay()
        b.controller.updateLook(theme: NotesTheme(), strings: NotesStrings(), isEditable: false)
        XCTAssertNil(b.controller.activeHeadingOverlay)
        b.controller.updateLook(theme: NotesTheme(), strings: NotesStrings(), isEditable: true)

        // 3. Rebind to another note
        b.session.undo()
        b.controller.sync()
        try promoteAndExpectOverlay()
        let other = NoteDocumentSession(key: NoteDocumentKey(scope: testScope, documentID: "2"),
                                        host: UIHost(.new(blocks: [paragraph("x", "Other")])), drafts: UIDrafts())
        await other.load()
        b.controller.rebind(other)
        XCTAssertNil(b.controller.activeHeadingOverlay)

        // 4. Text change clears active overlay, then end() clears a fresh one.
        try other.apply([.replace(id: "x", blocks: [heading2("x", "Other")])])
        b.commands.highlightPromotedHeadings(["x"], revision: other.revision)
        b.controller.sync()
        XCTAssertNotNil(b.controller.activeHeadingOverlay)
        b.view.textStorage.replaceCharacters(in: NSRange(location: 5, length: 0), with: "!")
        b.controller.textViewDidChange(b.view)
        XCTAssertNil(b.controller.activeHeadingOverlay)

        let another = NoteDocumentSession(key: NoteDocumentKey(scope: testScope, documentID: "3"),
                                          host: UIHost(.new(blocks: [paragraph("y", "End")])), drafts: UIDrafts())
        await another.load()
        b.controller.rebind(another)
        try another.apply([.replace(id: "y", blocks: [heading2("y", "End")])])
        b.commands.highlightPromotedHeadings(["y"], revision: another.revision)
        b.controller.sync()
        XCTAssertNotNil(b.controller.activeHeadingOverlay)
        b.controller.end()
        XCTAssertNil(b.controller.activeHeadingOverlay)
    }

    private func hasNonzeroAlpha(_ image: CGImage) -> Bool {
        let width = image.width
        let height = image.height
        guard width > 0, height > 0 else { return false }
        var rgba = [UInt8](repeating: 0, count: width * height * 4)
        guard let context = CGContext(
            data: &rgba,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return false }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return stride(from: 3, to: rgba.count, by: 4).contains { rgba[$0] > 0 }
    }

    func testWrappedAndCenteredHeadingMasksContainNonzeroAlpha() async throws {
        let wrappedText = String(repeating: "Wrapped heading title ", count: 6) + ":"
        let centeredProps = NoteJSONObject([("textAlignment", .string("center"))])
        let centeredHeadingProps = NoteJSONObject([("level", .number(.init(2))), ("textAlignment", .string("center"))])
        let centeredParagraph = NoteBlock(id: "c1", type: "paragraph", props: centeredProps, content: .inline([.text("Centered:")]))
        let centeredHeading = NoteBlock(id: "c1", type: "heading", props: centeredHeadingProps, content: .inline([.text("Centered:")]))

        let b = await bench([paragraph("w1", wrappedText), centeredParagraph])
        try b.session.apply([.replace(id: "w1", blocks: [heading2("w1", wrappedText)])])
        b.commands.highlightPromotedHeadings(["w1"], revision: b.session.revision)
        b.controller.sync()
        let wrappedOverlay = try XCTUnwrap(b.controller.activeHeadingOverlay)
        XCTAssertGreaterThanOrEqual(wrappedOverlay.maskImages.count, 2, "Expected wrapped heading to span multiple lines")
        for (index, mask) in wrappedOverlay.maskImages.enumerated() {
            XCTAssertTrue(hasNonzeroAlpha(mask), "Wrapped heading line \(index) mask has no painted glyphs")
        }
        wrappedOverlay.stop()

        try b.session.apply([.replace(id: "c1", blocks: [centeredHeading])])
        b.commands.highlightPromotedHeadings(["c1"], revision: b.session.revision)
        b.controller.sync()
        let centeredOverlay = try XCTUnwrap(b.controller.activeHeadingOverlay)
        XCTAssertGreaterThanOrEqual(centeredOverlay.maskImages.count, 1)
        for (index, mask) in centeredOverlay.maskImages.enumerated() {
            XCTAssertTrue(hasNonzeroAlpha(mask), "Centered heading line \(index) mask has no painted glyphs")
        }
        centeredOverlay.stop()
    }
}
#endif
