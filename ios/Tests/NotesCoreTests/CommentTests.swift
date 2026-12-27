import Foundation
import XCTest
@testable import NotesCore

/// E18, E23: comments keep their place or say that it is gone.
@MainActor final class CommentTests: XCTestCase {
    private func anchor(_ from: Int, _ to: Int, _ quote: String = "") -> NoteCommentAnchor { NoteCommentAnchor(blockID: "b1", from: from, to: to, quote: quote) }
    private func mapped(_ anchor: NoteCommentAnchor, _ operation: NoteOperation, _ file: NoteFile) throws -> NoteCommentAnchor {
        anchor.mapped(through: operation, before: file, after: try applying([operation], to: file))
    }

    func testRangesMove() throws {
        let file = Fixture.note("0123456789")
        for (from, to, text, start, end) in [
            (0, 0, "ab", 5, 8), (3, 3, "a", 4, 7), (4, 4, "a", 3, 7), (6, 6, "a", 3, 6), (8, 9, "", 3, 6),
            (0, 2, "", 1, 4), (2, 4, "x", 3, 5), (5, 7, "x", 3, 5), (4, 5, "xyz", 3, 8)
        ] {
            let result = try mapped(anchor(3, 6), replaceText("b1", from, to, "0123456789".utf16Slice(from, to), text), file)
            XCTAssertEqual([result.from, result.to], [start, end], "\(from) \(to) \(text)")
            XCTAssertNil(result.invalidation)
        }
    }

    func testRemovedTextNeverAttachesAgain() throws {
        // The same word stands twice.
        let file = Fixture.note("word and word", "word")
        let gone = try mapped(anchor(0, 4, "word"), replaceText("b1", 0, 5, "word ", ""), file)
        XCTAssertEqual(gone.invalidation, .textRemoved)
        let after = Fixture.note("word", "word")
        XCTAssertEqual(gone.mapped(through: .move(ids: ["b2"], place: .start), before: after, after: after), gone)
        // Also not when its block changes again, or when the word is typed again in the same place.
        XCTAssertEqual(try mapped(gone, replaceText("b1", 0, 0, "", "word "), after), gone)
        XCTAssertEqual(try mapped(gone, .replace(id: "b1", blocks: [Fixture.paragraph("b1", "wo"), Fixture.paragraph("c", "rd")]), after), gone)
        let block = try mapped(anchor(0, 4, "word"), .remove(ids: ["b1"]), file)
        XCTAssertEqual(block.invalidation, .blockRemoved)
        XCTAssertEqual(block.quote, "word")
        let edited = try mapped(anchor(9, 13, "word"), replaceText("b1", 0, 4, "word", "x"), file)
        XCTAssertEqual([edited.from, edited.to], [6, 10])
    }

    func testOtherOperationsKeepIt() throws {
        let file = Fixture.note("0123456789", "two")
        for operation in [NoteOperation.update(id: "b1", blockType: "heading", props: nil), .move(ids: ["b1"], place: .end), replaceText("b2", 0, 1, "t", "T"),
                          .insert(place: .start, blocks: [Fixture.paragraph("n", "0123")])] {
            XCTAssertEqual(try mapped(anchor(3, 6), operation, file), anchor(3, 6))
        }
        let marks = NoteEditing.operations(for: NotesCommandID.bold, in: file, selection: range("b1", 2, "b1", 8))
        XCTAssertEqual(try mapped(anchor(3, 6), marks[0], file), anchor(3, 6))
    }

    func testActionsAreOneList() {
        let own = NoteComment(id: "c", authorName: "Sam", isOwn: true, text: "x", createdAt: Date())
        let other = NoteComment(id: "d", authorName: "Kim", isOwn: false, text: "y", createdAt: Date())
        var thread = NoteCommentThread(id: "t", anchor: nil, comments: [own, other], isResolved: false)
        func actions(_ comment: NoteComment, _ rights: NotesCapabilities) -> [NoteCommentAction] { NoteCommentAction.available(for: comment, in: thread, capabilities: rights) }
        XCTAssertEqual(actions(own, []), [])
        XCTAssertEqual(actions(own, [.read]), [.copy])
        XCTAssertEqual(actions(own, [.read, .comment, .resolveComment, .copyLink]), [.reply, .copy, .copyLink, .edit, .resolve, .delete])
        XCTAssertEqual(actions(other, [.read, .comment]), [.reply, .copy])
        XCTAssertEqual(actions(other, [.read, .deleteAnyComment]), [.copy, .delete])
        thread.isResolved = true
        XCTAssertEqual(actions(own, [.read, .comment, .resolveComment]), [.copy, .edit, .reopen, .delete])
    }

    private func model() async -> (NoteCommentsModel, NoteDocumentSession, TestHost) {
        let host = TestHost()
        await host.put(Fixture.note("one two", "three"), noteVersion("v1"), at: key())
        await host.configure { $0.threads = [NoteCommentThread(id: "t1", anchor: NoteCommentAnchor(blockID: "b1", from: 4, to: 7, quote: "two"), comments: [
            NoteComment(id: "c1", authorName: "Sam", isOwn: true, text: "Sure?", createdAt: Date(timeIntervalSinceReferenceDate: 0))
        ], isResolved: false)] }
        let session = await openSession(host)
        let model = NoteCommentsModel(session: session, host: host)
        await model.load()
        return (model, session, host)
    }

    func testAnchorsFollowTheOpenNoteAndUndo() async throws {
        let (model, session, _) = await model()
        try session.apply([replaceText("b1", 0, 0, "", "x ")])
        XCTAssertEqual(model.threads[0].anchor?.from, 6)
        await model.load()   // The server still has the old text.
        XCTAssertEqual(model.threads[0].anchor?.from, 6)
        session.undo()
        XCTAssertEqual(model.threads[0].anchor?.from, 4)
        session.redo()
        XCTAssertEqual(model.threads[0].anchor?.from, 6)
        try session.apply([.remove(ids: ["b1"])])
        XCTAssertEqual(model.threads[0].anchor?.invalidation, .blockRemoved)
        session.undo()
        XCTAssertNotNil(session.file.block(id: "b1"))
        XCTAssertEqual(model.threads[0].anchor?.invalidation, .blockRemoved)
        await model.load()
        XCTAssertEqual(model.threads[0].anchor?.invalidation, .blockRemoved)
    }

    func testFormatAndItsUndoKeepTheAnchor() async throws {
        let (model, session, _) = await model()
        try session.apply([.replace(id: "b1", blocks: [Fixture.paragraph("b1", "one "), NoteBlock(newID: nil, type: "paragraph", content: .inline([.text("two")]))])])
        let anchor = model.threads[0].anchor!
        XCTAssertNotEqual(anchor.blockID, "b1")
        XCTAssertEqual(session.file.text(anchor.blockID)?.utf16Slice(anchor.from, anchor.to), "two")
        session.undo()
        XCTAssertEqual(model.threads[0].anchor, NoteCommentAnchor(blockID: "b1", from: 4, to: 7, quote: "two"))
    }

    func testDoubleTapSendsOnce() async throws {
        let (model, _, host) = await model()
        let gate = Gate()
        await host.configure { $0.commentGate = gate }
        let change = NoteCommentChange.reply(threadID: "t1", text: "Yes")
        let first = Task { await model.submit(change) }
        await gate.arrived()
        let second = await model.submit(change)
        XCTAssertFalse(second)
        await gate.open()
        let result = await first.value
        XCTAssertTrue(result)
        let count = await host.changes.count
        XCTAssertEqual(count, 1)
        XCTAssertNil(model.draft)
    }

    func testRetryKeepsDraftAndID() async throws {
        let (model, _, host) = await model()
        let change = NoteCommentChange.reply(threadID: "t1", text: "Yes")
        await host.configure { $0.commentFailure = .offline }
        let failed = await model.submit(change)
        XCTAssertFalse(failed)
        XCTAssertEqual(model.draft, change)
        XCTAssertEqual(model.failure, .offline)
        await host.configure { $0.commentFailure = nil }
        let sent = await model.submit(change)
        XCTAssertTrue(sent)
        await model.submit(.reply(threadID: "t1", text: "Other"))
        let ids = await host.changes.map(\.1)
        XCTAssertEqual(ids[0], ids[1])
        XCTAssertNotEqual(ids[1], ids[2])
    }

    func testRevokedAccessClearsEverythingAtOnce() async throws {
        let (model, _, host) = await model()
        let gate = Gate()
        await host.configure { $0.commentGate = gate }
        let submit = Task { await model.submit(.reply(threadID: "t1", text: "secret")) }
        await gate.arrived()
        model.accessRevoked()
        XCTAssertEqual(model.threads, [])
        XCTAssertNil(model.draft)
        await gate.open()
        _ = await submit.value
        XCTAssertEqual(model.threads, [])
        XCTAssertTrue(model.isRevoked)

        let (other, _, otherHost) = await self.model()
        await otherHost.configure { $0.rights = [] }
        let sent = await other.submit(.reply(threadID: "t1", text: "x"))
        XCTAssertFalse(sent)
        XCTAssertEqual(other.threads, [])
        let changes = await otherHost.changes.count
        XCTAssertEqual(changes, 0)
    }

    func testDeleteOfAnotherPersonNeedsTheRight() async throws {
        let (model, _, host) = await model()
        await host.configure { host in
            host.threads[0].comments.append(NoteComment(id: "c2", authorName: "Kim", isOwn: false, text: "No", createdAt: Date(timeIntervalSinceReferenceDate: 0)))
        }
        await model.load()
        let refused = await model.submit(.delete(threadID: "t1", commentID: "c2"))
        XCTAssertFalse(refused)
        XCTAssertEqual(model.failure, .permissionDenied)
        XCTAssertFalse(model.threads.isEmpty)
        let allowed = await model.submit(.delete(threadID: "t1", commentID: "c1"))
        XCTAssertTrue(allowed)
    }

    func testCommentAnchorFromASelection() {
        let file = Fixture.note("a👩‍👩‍👧‍👦b", "two")
        let anchor = NoteEditing.commentAnchor(for: range("b1", 2, "b1", 5), in: file)
        XCTAssertEqual(anchor?.quote, "👩‍👩‍👧‍👦")
        XCTAssertNil(NoteEditing.commentAnchor(for: caret("b1", 1), in: file))
        XCTAssertNil(NoteEditing.commentAnchor(for: range("b1", 0, "b2", 1), in: file))
    }
}
