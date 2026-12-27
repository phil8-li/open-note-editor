#if canImport(UIKit)
import SwiftUI
import UIKit
import XCTest
@testable import NotesUI

/// E08, E23, E24, E26: pages, actions and the one place of a message.
@MainActor final class FlowTests: XCTestCase {
    private func show(_ view: some View) -> UIWindow {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        return window
    }

    func testMessageGoesToTheAppOrToTheBanner() async {
        let own = NotesFlowModel(host: UIHost(.new()), drafts: UIDrafts(), scope: testScope)
        await own.library.load()
        await own.library.perform(.archive, on: ["1"])
        XCTAssertEqual(own.banner?.message, NotesStrings().archivedOne)
        await own.banner?.undoOperation?.perform()
        XCTAssertEqual(own.banner?.message, NotesStrings().undone)

        var messages: [String] = []
        let app = NotesFlowModel(host: UIHost(.new()), drafts: UIDrafts(), scope: testScope)
        app.handler = { messages.append($0.message) }
        await app.library.load()
        await app.library.perform(.archive, on: ["1"])
        XCTAssertNil(app.banner)
        XCTAssertEqual(messages, [NotesStrings().archivedOne])
        app.close()
        app.send(NotesFeedback(id: UUID(), kind: .info, message: "late", undoOperation: nil))
        XCTAssertEqual(messages.count, 1)
    }

    func testNoteStaysOpenUntilItLeavesThePath() async {
        let model = NotesFlowModel(host: UIHost(.new(blocks: [paragraph("a", "one")])), drafts: UIDrafts(), scope: testScope)
        let detail = model.detail("1")
        await model.open("1")
        model.pathChanged([.folder(id: "1"), .note(id: "1", parentFolderID: "1")])
        XCTAssertFalse(detail.session.isClosed)
        XCTAssertTrue(model.detail("1") === detail)
        model.pathChanged([.folder(id: "1")])   // A folder with the id of the note.
        for _ in 0..<200 where !detail.session.isClosed { try? await Task.sleep(for: .milliseconds(5)) }
        XCTAssertTrue(detail.session.isClosed)
        XCTAssertFalse(model.detail("1") === detail)
    }

    /// Neither the server nor the disk takes the text, and the person opens the note again at once.
    func testReopenedNoteStillHasTheOnlyCopy() async throws {
        let host = UIHost(.new(blocks: [paragraph("a", "one")]))
        let model = NotesFlowModel(host: host, drafts: FullDisk(), scope: testScope)
        let detail = model.detail("1")
        await model.open("1")
        try detail.session.apply([.replaceText(id: "a", cell: nil, from: 0, to: 3, expect: "one", text: "only here")])
        await host.setOffline(true)
        model.pathChanged([])
        let again = await model.claim("1")
        XCTAssertTrue(again === detail)
        XCTAssertEqual(again?.session.file.block(id: "a")?.plainText, "only here")
        XCTAssertEqual(again?.session.isClosed, false)
        XCTAssertEqual(model.banner?.kind, .error)
        await host.setOffline(false)
        model.pathChanged([])
        let fresh = await model.claim("1")
        XCTAssertFalse(fresh === detail)
        let saved = await host.snapshot.file.block(id: "a")?.plainText
        XCTAssertEqual(saved, "only here")
    }

    func testIDsThatOnlyLookEqualAreTwoNotes() {
        let model = NotesFlowModel(host: UIHost(.new()), drafts: UIDrafts(), scope: testScope)
        XCTAssertFalse(model.detail("\u{e9}") === model.detail("e\u{301}"))
    }

    func testFlowLaysOut() async {
        var state = NotesNavigationState()
        let binding = Binding(get: { state }, set: { state = $0 })
        let window = show(NotesFlow(host: UIHost(.new(blocks: [paragraph("a", "one")])), drafts: UIDrafts(), scope: testScope, navigation: binding))
        try? await Task.sleep(for: .milliseconds(200))
        window.layoutIfNeeded()
        XCTAssertGreaterThan(window.rootViewController?.view.subviews.count ?? 0, 0)
        window.isHidden = true
    }

    func testItemActionsFollowRightsAndState() {
        let strings = NotesStrings()
        var item = NoteItem(id: "1", folderID: nil, title: "", excerpt: "", icon: NoteIcon(), modifiedAt: Date(), version: NoteVersion(rawValue: "v"), capabilities: [.read, .archive, .restore, .favorite])
        XCTAssertEqual(NotesItemActions.actions(for: item, strings: strings, canSelect: false).map(\.id), ["favorite", "archive"])
        item.isArchived = true
        item.isFavorite = true
        XCTAssertEqual(NotesItemActions.actions(for: item, strings: strings, canSelect: true).map(\.id), ["select", "unfavorite", "restore"])
        XCTAssertTrue(Set(NotesItemActions.actions(for: item, strings: strings, canSelect: true).map(\.id)).isDisjoint(with: NotesCommandID.textFormat))
    }

    func testDraggedNoteBelongsToItsAccount() {
        let other = NoteScope(accountID: "acct-beta", workspaceID: "main")
        XCTAssertEqual(NotesKey.dropped(NotesKey.dragged("1", in: testScope), in: testScope), "1")
        XCTAssertNil(NotesKey.dropped(NotesKey.dragged("1", in: testScope), in: other))
        XCTAssertNotEqual(NotesKey.make("a/b", "c"), NotesKey.make("a", "b/c"))
        XCTAssertNotEqual(NotesRoute.folder(id: "1").pageKey, NotesRoute.note(id: "1", parentFolderID: nil).pageKey)
    }

    func testReviewsLayOut() async {
        let session = NoteDocumentSession(key: testKey, host: UIHost(.new(blocks: [paragraph("a", "one")])), drafts: UIDrafts())
        await session.load()
        _ = show(FormatReview(model: NoteFormatModel(session: session, host: UIHost(.new()))))
        var draft = NoteDictationDraft(id: UUID(), key: testKey, rawTranscript: "raw", editedText: "edited")
        _ = show(DictationReview(draft: Binding(get: { draft }, set: { draft = $0 }), onInsert: {}, onDiscard: {}))
        XCTAssertEqual(draft.rawTranscript, "raw")
    }
}
#endif
