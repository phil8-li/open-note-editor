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
    private func picture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testEditArchiveUndoReopen() {
        launch()
        picture("library")
        openNote()
        any("notes.editor.body").tap()
        any("notes.editor.body").typeText("Zebra ")
        XCTAssertTrue(text("notes.editor.body").contains("Zebra"))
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
        XCTAssertTrue(text("notes.editor.body").contains("Zebra"))
        XCTAssertEqual(text("notes.editor.body").components(separatedBy: "Zebra").count, 2)
    }

    func testFormatPanelKeepsKeyboardAndSelection() {
        launch()
        openNote("2")
        let body = any("notes.editor.body")
        body.tap()
        body.press(forDuration: 1.2)
        if app.menuItems["Select All"].waitForExistence(timeout: 3) { app.menuItems["Select All"].tap() }
        let hadKeyboard = app.keyboards.firstMatch.exists
        tap("notes.command.format")
        XCTAssertTrue(any("notes.command.bold").waitForExistence(timeout: 5))
        picture("format-panel")
        XCTAssertGreaterThan(any("notes.command.bold").frame.minY, app.frame.midY / 2)
        tap("notes.command.bold")
        XCTAssertEqual(app.keyboards.firstMatch.exists, hadKeyboard)
        tap("notes.command.undo")
    }

    func testCollectionsHaveNoTextFormat() {
        launch()
        for id in ["notes.command.format", "notes.command.auto-format", "notes.command.bold"] { XCTAssertFalse(any(id).exists) }
        tap("notes.command.select")
        XCTAssertTrue(any("notes.selection.cancel").exists)
        tap("notes.card.1")
        tap("notes.card.2")
        waits(any("notes.selection.count"), "label BEGINSWITH %@", "2")
        for id in ["notes.command.format", "notes.command.auto-format"] { XCTAssertFalse(any(id).exists) }
        picture("selection")
        tap("notes.selection.cancel")
        XCTAssertFalse(any("notes.selection.count").exists)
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
        app.alerts.buttons["Delete"].tap()
        XCTAssertTrue(any("notes.comment.t1.c1").waitForNonExistence(timeout: 10))
    }

    func testFormatReviewAndUndo() {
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
        tap("notes.feedback.action")
        waits(any("notes.editor.body"), "value BEGINSWITH %@", "Topics\nWe talked")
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
