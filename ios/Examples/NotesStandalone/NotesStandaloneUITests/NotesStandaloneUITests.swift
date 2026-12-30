import XCTest

/// The app without another UI package: navigation, editing, comments, format, undo and faults.
@MainActor final class NotesStandaloneUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func launch(_ arguments: String...) {
        app.launchArguments = arguments
        app.launch()
        XCTAssertTrue(any("notes.card.1").waitForExistence(timeout: 20))
    }
    private func any(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    private func tap(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(any(id).waitForExistence(timeout: 10), id, file: file, line: line)
        any(id).tap()
    }
    /// A menu item. The system decides if it passes the identifier on, so its label works too.
    private func item(_ id: String, _ label: String) -> XCUIElement {
        let byID = any("notes.action.\(id)")
        return byID.waitForExistence(timeout: 3) ? byID : app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
    }
    private func openNote(_ id: String = "1") {
        tap("notes.card.\(id)")
        XCTAssertTrue(any("notes.editor.body").waitForExistence(timeout: 10))
    }
    private func goBack() { app.navigationBars.buttons.element(boundBy: 0).tap() }
    private func text(_ id: String) -> String { any(id).value as? String ?? "" }
    private func waits(_ element: XCUIElement, _ format: String, _ value: String, file: StaticString = #filePath, line: UInt = #line) {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: format, value), object: element)
        XCTAssertEqual(XCTWaiter().wait(for: [expectation], timeout: 10), .completed, file: file, line: line)
    }
    private func waits(_ element: XCUIElement, selected: Bool, file: StaticString = #filePath, line: UInt = #line) {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: selected ? "isSelected == YES" : "isSelected == NO"), object: element)
        XCTAssertEqual(XCTWaiter().wait(for: [expectation], timeout: 10), .completed, file: file, line: line)
    }
    private func picture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testEditArchiveUndoReopen() {
        app.launchEnvironment["NOTES_STANDALONE_UITEST_HOLD_UNDO"] = "1"
        launch()
        picture("library")
        openNote()
        any("notes.editor.body").tap()
        any("notes.editor.body").typeText("Zebra ")
        waits(any("notes.editor.body"), "value CONTAINS %@", "Zebra")
        picture("detail-keyboard")
        // With a hardware keyboard there is nothing to hide.
        if any("notes.command.dismiss-keyboard").waitForExistence(timeout: 3) { tap("notes.command.dismiss-keyboard") }
        goBack()
        tap("notes.context.more.1")
        item("archive", "Archive").tap()
        XCTAssertTrue(any("notes.feedback").waitForExistence(timeout: 10))
        XCTAssertFalse(any("notes.card.1").exists)
        picture("archive-banner")
        tap("notes.feedback.action")
        XCTAssertTrue(any("notes.card.1").waitForExistence(timeout: 10))
        openNote()
        waits(any("notes.editor.body"), "value CONTAINS %@", "Zebra")
        XCTAssertEqual(text("notes.editor.body").components(separatedBy: "Zebra").count, 2)
    }

    /// With the real keyboard, whose edits are not the same as those of a test inside of the app.
    func testTypingInAHeadingLeavesTheNextParagraphAlone() {
        launch()
        openNote("2")
        let body = any("notes.editor.body")
        let top = any("notes.editor.title").frame.maxY - body.frame.minY
        let before = text("notes.editor.body").components(separatedBy: "\n")
        XCTAssertEqual(before.first, "Topics")
        body.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 22, dy: top + 24)).tap()
        tap("notes.command.format")
        XCTAssertTrue(any("notes.command.heading-1").waitForExistence(timeout: 10))
        XCTAssertTrue(any("notes.command.heading-1").isEnabled, "A caret at the start is a place too")
        tap("notes.command.heading-1")
        waits(any("notes.command.heading-1"), selected: true)
        body.typeText(" E2EOK")
        picture("heading-typed")
        XCTAssertEqual(text("notes.editor.body").components(separatedBy: "\n"), [" E2EOKTopics"] + before.dropFirst())
        XCTAssertTrue(any("notes.command.heading-1").isSelected, "The caret stays in the heading")
        body.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 60, dy: top + 76)).tap()
        waits(any("notes.command.heading-1"), selected: false)
    }

    func testFormatPanelKeepsKeyboardAndSelection() {
        launch()
        openNote("3")
        let body = any("notes.editor.body")
        // The first word of the first line.
        let word = body.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 70, dy: any("notes.editor.title").frame.maxY - body.frame.minY + 24))
        // On iOS 18 the first tap can be consumed by keyboard presentation.
        // Focus first so the double tap selects the word instead of placing a caret.
        word.tap()
        // The keyboard moves the toolbar. Wait for the button to accept a tap.
        let format = any("notes.command.format")
        XCTAssertTrue(format.wait(for: \.isHittable, toEqual: true, timeout: 10))
        word.doubleTap()
        let hadKeyboard = app.keyboards.firstMatch.exists
        tap("notes.command.format")
        let bold = any("notes.command.bold")
        XCTAssertTrue(bold.waitForExistence(timeout: 5))
        XCTAssertTrue(bold.isEnabled, "A word is selected")
        XCTAssertFalse(bold.isSelected)
        picture("format-panel")
        // One bar: the panel stands directly above it, below the text.
        XCTAssertGreaterThan(bold.frame.minY, any("notes.editor.title").frame.maxY)
        XCTAssertLessThan(bold.frame.maxY, any("notes.command.format").frame.minY + 1)
        let before = text("notes.editor.body")
        bold.tap()
        waits(bold, selected: true)
        XCTAssertTrue(any("notes.command.undo").isEnabled, "Formatting changed the note, not just the typing style")
        XCTAssertEqual(app.keyboards.firstMatch.exists, hadKeyboard)
        XCTAssertEqual(text("notes.editor.body"), before)
        picture("format-bold")
        // The same word is still selected: the command takes the mark away again.
        bold.tap()
        waits(bold, selected: false)
        tap("notes.command.undo")
        waits(bold, selected: true)
        tap("notes.command.undo")
        waits(bold, selected: false)
    }

    func testCollectionsHaveNoTextFormat() {
        launch()
        for id in ["notes.command.format", "notes.command.auto-format", "notes.command.bold"] { XCTAssertFalse(any(id).exists) }
        tap("notes.command.select")
        XCTAssertTrue(any("notes.selection.cancel").waitForExistence(timeout: 10))
        tap("notes.card.1")
        tap("notes.card.2")
        waits(any("notes.selection.count"), "label BEGINSWITH %@", "2")
        for id in ["notes.command.format", "notes.command.auto-format"] { XCTAssertFalse(any(id).exists) }
        picture("selection")
        tap("notes.selection.cancel")
        XCTAssertTrue(any("notes.selection.count").waitForNonExistence(timeout: 10))
    }

    func testPartialFailureKeepsTheFailedNote() {
        launch("partial")
        tap("notes.command.select")
        tap("notes.card.1")
        tap("notes.card.2")
        tap("notes.command.archive")
        XCTAssertTrue(any("notes.selection.retry").waitForExistence(timeout: 10))
        waits(any("notes.selection.count"), "label BEGINSWITH %@", "1")
        picture("partial-failure")
        tap("notes.selection.retry")   // One note alone is the first of its batch.
        XCTAssertTrue(any("notes.selection.count").waitForNonExistence(timeout: 10))
    }

    func testCommentsMenuAndDeleteConfirmation() {
        launch()
        openNote()
        tap("notes.command.comments")
        XCTAssertTrue(any("notes.comment.t1.c1").waitForExistence(timeout: 10))
        picture("comments")
        tap("notes.comment.more.c2")
        let reply = item("reply", "Reply")
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Delete"].exists)   // The comment of another person.
        reply.tap()
        any("notes.comment.input").typeText("Thanks")
        tap("notes.comment.send")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Thanks'")).firstMatch.waitForExistence(timeout: 10)
            || app.otherElements.containing(NSPredicate(format: "label CONTAINS 'Thanks'")).firstMatch.exists)
        tap("notes.comment.more.c1")
        item("delete", "Delete").tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 5))
        app.alerts.buttons["Cancel"].tap()
        XCTAssertTrue(any("notes.comment.t1.c1").exists)
        tap("notes.comment.more.c1")
        item("delete", "Delete").tap()
        // Some runtimes expose the destructive button and its nested label
        // as two buttons. Scope the tap to the confirmation, not the menu.
        let confirm = app.alerts.firstMatch.buttons.matching(identifier: "notes.confirm").firstMatch
        XCTAssertTrue(confirm.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertEqual(confirm.label, "Delete")
        confirm.tap()
        XCTAssertTrue(any("notes.comment.t1.c1").waitForNonExistence(timeout: 10))
    }

    func testFormatReviewAndUndo() {
        app.launchEnvironment["NOTES_STANDALONE_UITEST_HOLD_UNDO"] = "1"
        launch()
        openNote("2")
        tap("notes.command.auto-format")
        XCTAssertTrue(app.alerts.buttons["Continue"].waitForExistence(timeout: 10))
        app.alerts.buttons["Continue"].tap()
        XCTAssertTrue(any("notes.format.extent").waitForExistence(timeout: 10))
        XCTAssertTrue(any("notes.format.hunk.t").exists)
        XCTAssertFalse(any("notes.format.confirm").isEnabled)
        picture("format-review")
        tap("notes.format.accept-all")
        tap("notes.format.confirm")
        XCTAssertTrue(any("notes.feedback.action").waitForExistence(timeout: 10))
        picture("format-applied")
        // The demo cuts the paragraph after its first sentence.
        let formatted = "Topics\nWe talked about the new beds and the old fence. \nThe fence needs paint."
        XCTAssertEqual(text("notes.editor.body"), formatted)
        tap("notes.feedback.action")
        waits(any("notes.editor.body"), "value == %@", formatted.replacingOccurrences(of: ". \n", with: ". "))
    }

    /// The marker stands in front of the words, and a tap on it checks the item.
    func testChecklistMarker() {
        launch()
        openNote()
        picture("checklist")
        let title = any("notes.editor.title").frame
        let body = any("notes.editor.body")
        // Two paragraphs, then the item. Its marker is left of the text.
        let start = app.coordinate(withNormalizedOffset: .zero)
        var isChecked = false
        for y in stride(from: title.maxY + 82, through: title.maxY + 98, by: 8) where !isChecked {
            start.withOffset(CGVector(dx: 34, dy: y)).tap()
            isChecked = any("notes.command.undo").wait(for: \.isEnabled, toEqual: true, timeout: 3)
        }
        XCTAssertTrue(isChecked, "A tap on the marker changes the note")
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        XCTAssertTrue(body.exists)
        picture("checklist-checked")
    }

    func testRevokedNoteIsReadOnly() {
        launch("revoked")
        openNote()
        XCTAssertTrue(any("notes.detail.status").waitForExistence(timeout: 5))
        XCTAssertFalse(any("notes.command.format").isEnabled)
        let before = text("notes.editor.body")
        any("notes.editor.body").tap()
        XCTAssertFalse(app.keyboards.firstMatch.waitForExistence(timeout: 2))
        XCTAssertEqual(text("notes.editor.body"), before)
        tap("notes.command.comments")
        XCTAssertTrue(any("notes.comment.t1.c1").waitForExistence(timeout: 10))
        XCTAssertFalse(any("notes.comment.input").exists)
    }

    func testCanceledSwipeBackKeepsTheNoteOpen() {
        launch("pop-probe")
        openNote("2")
        let body = any("notes.editor.body")
        body.tap()
        body.typeText("Draft ")
        // Slow and short, with a rest at the end: the system goes back to the note.
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.3))
        edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: 70, dy: 0)), withVelocity: XCUIGestureVelocity(rawValue: 40), thenHoldForDuration: 1)
        // Without this, a swipe that never began would pass too.
        waits(any("demo.pop"), "label == %@", "canceled 1, finished 0")
        XCTAssertTrue(body.exists)
        waits(body, "value CONTAINS %@", "Draft")
        body.typeText("more ")
        waits(body, "value CONTAINS %@", "Draft more")
        picture("canceled-swipe")
    }

    func testDeclinedFormatChangesNothing() {
        launch()
        openNote("2")
        let before = text("notes.editor.body")
        tap("notes.command.auto-format")
        XCTAssertTrue(app.alerts.buttons["Not now"].waitForExistence(timeout: 10))
        app.alerts.buttons["Not now"].tap()
        tap("notes.format.cancel")
        XCTAssertEqual(text("notes.editor.body"), before)
    }

    func testAccountsWithTheSameIDs() {
        launch()
        openNote()
        XCTAssertTrue(text("notes.editor.body").contains("Water"))
        goBack()
        tap("notes.nav.sidebar")
        app.segmentedControls.buttons["Beta"].tap()
        XCTAssertTrue(any("notes.card.1").waitForExistence(timeout: 10))
        openNote()
        XCTAssertTrue(text("notes.editor.body").contains("other account"))
        XCTAssertFalse(text("notes.editor.body").contains("Water"))
    }

    func testConflictShowsBothChoices() {
        launch("conflict")
        openNote("2")
        any("notes.editor.body").tap()
        any("notes.editor.body").typeText("Mine ")
        XCTAssertTrue(any("notes.conflict.local").waitForExistence(timeout: 15))
        picture("conflict")
        tap("notes.conflict.local")
        XCTAssertTrue(any("notes.conflict.local").waitForNonExistence(timeout: 10))
        XCTAssertTrue(text("notes.editor.body").contains("Mine"))
    }

    func testLostAnswerIsConfirmedOnce() {
        launch("timeout")
        openNote("2")
        any("notes.editor.body").tap()
        any("notes.editor.body").typeText("Once ")
        XCTAssertTrue(app.buttons["Try again"].waitForExistence(timeout: 15))
        app.buttons["Try again"].tap()
        XCTAssertTrue(app.buttons["Try again"].waitForNonExistence(timeout: 10))
        XCTAssertEqual(text("notes.editor.body").components(separatedBy: "Once").count, 2)
    }

    func testDictationKeepsTheRawTranscript() {
        launch()
        tap("notes.nav.sidebar")
        tap("demo.dictation")
        XCTAssertTrue(any("notes.dictation.raw").waitForExistence(timeout: 10))
        XCTAssertEqual(any("notes.dictation.raw").label, "um the fence is uh done")
        picture("dictation")
        tap("notes.dictation.insert")
        openNote("2")
        waits(any("notes.editor.body"), "value CONTAINS %@", "The fence is done.")
    }

    func testDictationGoesToTheOpenAccount() {
        launch()
        tap("notes.nav.sidebar")
        app.segmentedControls.buttons["Beta"].tap()
        XCTAssertTrue(any("notes.card.2").waitForExistence(timeout: 10))
        tap("notes.nav.sidebar")
        tap("demo.dictation")
        tap("notes.dictation.insert")
        XCTAssertTrue(any("notes.dictation.raw").waitForNonExistence(timeout: 10))
        openNote("2")
        waits(any("notes.editor.body"), "value CONTAINS %@", "The fence is done.")
        XCTAssertTrue(text("notes.editor.body").contains("Second note"))
        goBack()
        tap("notes.nav.sidebar")
        app.segmentedControls.buttons["Alpha"].tap()
        XCTAssertTrue(any("notes.card.2").waitForExistence(timeout: 10))
        openNote("2")
        XCTAssertFalse(text("notes.editor.body").contains("The fence is done."))
    }

    func testDictationStaysWhenItCannotBeSaved() {
        launch()
        tap("notes.nav.sidebar")
        let row = app.switches["demo.fault.offline"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        (row.switches.firstMatch.exists ? row.switches.firstMatch : row).tap()
        waits(row, "value == %@", "1")
        tap("demo.dictation")
        tap("notes.dictation.insert")
        XCTAssertTrue(any("demo.dictation.error").waitForExistence(timeout: 10))
        XCTAssertEqual(any("notes.dictation.raw").label, "um the fence is uh done")
    }

    func testLargeTextAndLandscape() {
        app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"]
        app.launch()
        XCTAssertTrue(any("notes.card.1").waitForExistence(timeout: 20))
        XCTAssertGreaterThan(any("notes.card.1").frame.width, app.frame.width * 0.7)   // One column.
        picture("large-text")
        openNote()
        XCUIDevice.shared.orientation = .landscapeLeft
        picture("landscape")
        XCTAssertTrue(any("notes.editor.body").exists)
        XCUIDevice.shared.orientation = .portrait
    }
}
