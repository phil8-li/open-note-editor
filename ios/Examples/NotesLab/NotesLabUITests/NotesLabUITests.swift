@preconcurrency import XCTest

@MainActor
final class NotesLabUITests: XCTestCase {
    nonisolated override func setUpWithError() throws {
        continueAfterFailure = false
    }

    // MARK: - Helpers

    private func launch(arguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = arguments
        app.launch()
        return app
    }

    private func attachScreenshot(_ name: String) {
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    // On iPhone Duo the system Back button can live outside the navigation
    // bar. The first toolbar button in that layout is Share.
    private func systemBack(in app: XCUIApplication) -> XCUIElement {
        let system = app.buttons["BackButton"].firstMatch
        if system.waitForExistence(timeout: 2) { return system }
        return app.navigationBars.firstMatch.buttons.matching(
            NSPredicate(format: "identifier != %@ AND identifier != %@", "mobile.nav.share", "mobile.nav.more")
        ).firstMatch
    }

    private func waitForElement(_ id: String, in app: XCUIApplication, timeout: TimeInterval = 10) -> XCUIElement {
        let el = element(id, in: app)
        XCTAssertTrue(el.waitForExistence(timeout: timeout), "Expected element '\(id)' to exist.")
        return el
    }

    private func waitForEditorBody(in app: XCUIApplication, timeout: TimeInterval = 15) -> XCUIElement {
        let body = app.textViews["notes.editor.body"].firstMatch
        XCTAssertTrue(body.waitForExistence(timeout: timeout), "Expected editor text view 'notes.editor.body' to exist.")
        return body
    }

    /// Summarizes the editor body without including note text or titles in failure logs.
    private func redactedBodyDiagnostic(for body: XCUIElement, marker: String) -> String {
        guard let text = body.value as? String else {
            return "hasValue=false"
        }
        let firstLine = text.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? ""
        let markerCount = max(0, text.components(separatedBy: marker).count - 1)
        return "hasValue=true utf16Length=\(text.utf16.count) markerCount=\(markerCount) firstLineContainsMarker=\(firstLine.contains(marker))"
    }

    private func scrollToElement(_ id: String, in app: XCUIApplication, maxSwipes: Int = 5) -> XCUIElement {
        let el = element(id, in: app)
        if el.waitForExistence(timeout: 3) {
            return el
        }
        let container = app.collectionViews.firstMatch.exists
            ? app.collectionViews.firstMatch
            : app.tables.firstMatch
        for _ in 0..<maxSwipes {
            if container.exists {
                container.swipeUp()
            } else {
                app.swipeUp()
            }
            if el.exists {
                return el
            }
        }
        XCTAssertTrue(el.waitForExistence(timeout: 3), "Expected element '\(id)' to exist after scrolling.")
        return el
    }

    private func assertLabel(_ element: XCUIElement, contains text: String, timeout: TimeInterval = 8) {
        let predicate = NSPredicate(format: "label CONTAINS %@", text)
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: element)
        let result = XCTWaiter().wait(for: [expectation], timeout: timeout)
        XCTAssertEqual(result, .completed, "Expected element label '\(element.label)' to contain '\(text)'.")
    }

    // MARK: - Primary E2E vertical slice

    /// Opens note 1, edits text, navigates back, archives via the card context menu,
    /// taps native MobileToast Undo once, reopens note 1 to confirm the edit survived once,
    /// and verifies the unknown custom block stayed byte-identical to its baseline.
    func testPrimaryVerticalSliceAndUnknownBlockRoundTrip() {
        // A slow screenshot can outlast Undo. Only the tap should dismiss it.
        let app = launch(arguments: ["toast-hold"])
        let card1 = waitForElement("notes.card.1", in: app, timeout: 15)
        // Note cards combine accessibility children, so verify the title via the card's label.
        assertLabel(card1, contains: "Alpha Field Log")
        // D14/E24: No text formatting command on library screen.
        XCTAssertFalse(element("mobile.command.format", in: app).exists)
        XCTAssertFalse(element("mobile.command.bold", in: app).exists)
        XCTAssertFalse(element("mobile.command.auto-format", in: app).exists)
        attachScreenshot("01-library-light")

        // Open note 1 and type the exact marker (including leading space).
        card1.tap()
        let body = waitForEditorBody(in: app)
        let marker = " E2EOK"
        body.tap()
        body.typeText(marker)
        let typedExp = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value CONTAINS %@", marker),
            object: body
        )
        let typedResult = XCTWaiter().wait(for: [typedExp], timeout: 15)
        XCTAssertEqual(
            typedResult,
            .completed,
            "Expected full E2E edit marker (including leading space) to appear intact immediately after typing (\(redactedBodyDiagnostic(for: body, marker: marker)))."
        )
        attachScreenshot("02-editor-detail")

        // D12/E20: Single Share and More controls in top bar; verify bar sits below status bar and all 3 controls are hittable.
        let navBar = app.navigationBars.firstMatch
        XCTAssertTrue(navBar.waitForExistence(timeout: 10), "Expected navigation bar on first visit.")
        let firstNavBarMinY = navBar.frame.minY
        XCTAssertGreaterThanOrEqual(firstNavBarMinY, 20, "Navigation bar must start below the status bar on first visit (minY=\(firstNavBarMinY)).")
        let firstBack = systemBack(in: app)
        let firstShare = app.buttons["mobile.nav.share"]
        let firstMore = app.buttons["mobile.nav.more"]
        XCTAssertTrue(firstBack.waitForExistence(timeout: 10) && firstBack.isHittable)
        XCTAssertTrue(firstShare.waitForExistence(timeout: 10) && firstShare.isHittable)
        XCTAssertTrue(firstMore.waitForExistence(timeout: 10) && firstMore.isHittable)
        XCTAssertEqual(app.buttons.matching(identifier: "mobile.nav.share").count, 1)
        XCTAssertEqual(app.buttons.matching(identifier: "mobile.nav.more").count, 1)
        let formatButton = app.buttons["mobile.command.format"].firstMatch
        let undoCommand = app.buttons["mobile.command.undo"].firstMatch
        XCTAssertTrue(formatButton.waitForExistence(timeout: 10))
        XCTAssertTrue(undoCommand.waitForExistence(timeout: 10))

        // Open Aa format panel.
        formatButton.tap()
        attachScreenshot("03-editor-format-panel")

        // Dismiss keyboard if shown before navigating back.
        let dismissKB = app.buttons["mobile.command.dismiss-keyboard"].firstMatch
        if dismissKB.waitForExistence(timeout: 3) {
            dismissKB.tap()
        }

        // Navigate back to library.
        let backButton = systemBack(in: app)
        XCTAssertTrue(backButton.waitForExistence(timeout: 10))
        backButton.tap()
        let refreshedCard1 = waitForElement("notes.card.1", in: app)

        // Archive note 1 via the shared MobileUI context actions (More button, fallback long-press).
        let more1 = element("mobile.context.more.1", in: app)
        if more1.waitForExistence(timeout: 4) && more1.isHittable {
            more1.tap()
        } else {
            refreshedCard1.press(forDuration: 0.7)
        }
        let archiveByID = element("mobile.context.action.archive", in: app)
        let archiveByLabel = app.buttons["Archive"].firstMatch
        let archiveButton = archiveByID.waitForExistence(timeout: 4) ? archiveByID : archiveByLabel
        XCTAssertTrue(archiveButton.waitForExistence(timeout: 4), "Expected Archive action in context menu.")
        archiveButton.tap()

        // Verify native MobileToast appears and note 1 is removed from All Notes.
        let toast = waitForElement("mobile.toast", in: app, timeout: 8)
        XCTAssertTrue(toast.exists)
        XCTAssertFalse(element("notes.card.1", in: app).exists)
        let undoButton = waitForElement("mobile.toast.action", in: app, timeout: 5)
        attachScreenshot("04-archive-toast")

        // Tap Undo once; toast clears immediately and note 1 returns.
        undoButton.tap()
        let restoredCard = waitForElement("notes.card.1", in: app, timeout: 10)
        XCTAssertFalse(element("mobile.toast.action", in: app).exists)

        // Reopen note 1 and confirm the full marker is intact and appears exactly once.
        restoredCard.tap()
        let reopenedBody = waitForEditorBody(in: app)
        let reopenedExp = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value CONTAINS %@", marker),
            object: reopenedBody
        )
        let reopenedResult = XCTWaiter().wait(for: [reopenedExp], timeout: 15)
        XCTAssertEqual(
            reopenedResult,
            .completed,
            "Expected restored note 1 to contain the full E2E edit marker (\(redactedBodyDiagnostic(for: reopenedBody, marker: marker)))."
        )
        let reopenedValue = (reopenedBody.value as? String) ?? reopenedBody.label
        XCTAssertEqual(
            reopenedValue.components(separatedBy: marker).count,
            2,
            "Expected marker to appear exactly once after single undo."
        )
        // Verify the navigation bar stays at the exact same position below the status bar on the second visit,
        // and Back, Share, and More remain hittable (guards against top-safe-area loss during push).
        let secondNavBar = app.navigationBars.firstMatch
        XCTAssertTrue(secondNavBar.waitForExistence(timeout: 10), "Expected navigation bar on second visit.")
        let secondNavBarMinY = secondNavBar.frame.minY
        XCTAssertGreaterThanOrEqual(secondNavBarMinY, 20, "Navigation bar must start below the status bar on second visit (minY=\(secondNavBarMinY)).")
        XCTAssertEqual(secondNavBarMinY, firstNavBarMinY, accuracy: 1.0, "Navigation bar shifted between first and second visit.")
        let secondBack = systemBack(in: app)
        let secondShare = app.buttons["mobile.nav.share"]
        let secondMore = app.buttons["mobile.nav.more"]
        XCTAssertTrue(secondBack.waitForExistence(timeout: 10) && secondBack.isHittable)
        XCTAssertTrue(secondShare.waitForExistence(timeout: 10) && secondShare.isHittable)
        XCTAssertTrue(secondMore.waitForExistence(timeout: 10) && secondMore.isHittable)
        secondBack.tap()
        _ = waitForElement("notes.card.1", in: app)

        // Verify unknown custom block stayed byte-identical to its immutable baseline.
        waitForElement("lab.controls.open", in: app).tap()
        let roundTrip = scrollToElement("lab.diag.roundtrip", in: app)
        let roundTripText = "\(roundTrip.label) \((roundTrip.value as? String) ?? "")"
        XCTAssertTrue(
            roundTripText.contains("PASS"),
            "Expected unknown block baseline check to pass, got: \(roundTripText)"
        )
        waitForElement("lab.controls.done", in: app).tap()
    }

    // MARK: - Rapid consecutive mutations & stale undo

    func testRapidConsecutiveMoveRejectsStaleUndo() {
        let app = launch()
        waitForElement("lab.controls.open", in: app).tap()
        scrollToElement("lab.action.double-move", in: app).tap()
        let message = scrollToElement("lab.diag.message", in: app)
        assertLabel(message, contains: "PASS: moves=2 error=1 dedup=ok")
        waitForElement("lab.controls.done", in: app).tap()
    }

    // MARK: - Dual-account & ID "1" isolation

    func testDualAccountIsolationAndToastInvalidation() {
        let app = launch(arguments: ["toast-hold", "show-quick-toast"])
        let cardA = waitForElement("notes.card.1", in: app, timeout: 15)
        assertLabel(cardA, contains: "Alpha Field Log")
        XCTAssertTrue(waitForElement("notes.folder.1", in: app).exists)

        // Open sidebar/drawer if compact and confirm folder 1 destination exists without colliding with note 1.
        let openSidebar = element("mobile.sidebar.open", in: app)
        if openSidebar.exists && openSidebar.isHittable {
            openSidebar.tap()
            XCTAssertTrue(waitForElement("mobile.destination.folder.1", in: app).exists)
            XCTAssertFalse(element("mobile.destination.note.1", in: app).exists)
            let closeSidebar = element("mobile.sidebar.close", in: app)
            if closeSidebar.exists {
                closeSidebar.tap()
            }
        }

        // Locate both single-tap controls before emitting the held toast.
        let quickToast = app.buttons["lab.quick.toast"].firstMatch
        let quickSwitch = app.buttons["lab.account.quick-switch"].firstMatch
        XCTAssertTrue(quickToast.wait(for: \.isHittable, toEqual: true, timeout: 6), "Expected quick toast button.")
        XCTAssertTrue(quickSwitch.wait(for: \.isHittable, toEqual: true, timeout: 6), "Expected quick workspace switch button.")

        quickToast.tap()
        let toast = element("mobile.toast", in: app)
        XCTAssertTrue(toast.waitForExistence(timeout: 8), "Expected Account A scope toast to appear.")

        // Single-tap switch to Workspace B; switchAccount also records current.id immediately before
        // and after setActiveScope on the same MainActor turn (no timer interleaving possible).
        quickSwitch.tap()

        XCTAssertTrue(toast.waitForNonExistence(timeout: 12), "Expected Account A toast to dismiss on switch.")

        let cardB = waitForElement("notes.card.1", in: app, timeout: 8)
        assertLabel(cardB, contains: "Beta Launch Brief", timeout: 10)
        XCTAssertFalse(cardB.label.contains("Alpha Field Log"))
        attachScreenshot("05-account-b-library")

        // Verify the same-MainActor-turn diagnostic proves setActiveScope cleared the exact emitted toast ID.
        app.buttons["lab.controls.open"].firstMatch.tap()
        let diag = scrollToElement("lab.diag.switch-toast", in: app)
        let diagText = "\(diag.label) \((diag.value as? String) ?? "")"
        XCTAssertTrue(
            diagText.contains("PASS: cleared emitted toast synchronously"),
            "Expected switchAccount to synchronously clear emitted toast, got: \(diagText)"
        )
        waitForElement("lab.controls.done", in: app).tap()
    }

    // MARK: - Comments & chrome rollback

    func testCommentsSheetAndChromeRollback() {
        let app = launch(arguments: ["open-note-1"])
        _ = waitForEditorBody(in: app)
        // Detail view must not render the library utility strip as a second top bar row.
        XCTAssertFalse(element("lab.controls.open", in: app).exists)

        let commentsButton = element("mobile.command.comments", in: app)
        XCTAssertTrue(commentsButton.wait(for: \.isHittable, toEqual: true, timeout: 10))
        commentsButton.tap()
        // The iPad can finish the tap before the sheet and its rows appear.
        // Capture the sheet only once the first comment is ready for interaction.
        _ = waitForElement("notes.comments.done", in: app, timeout: 15)
        let commentMore = app.buttons["notes.comment.more.c-1"].firstMatch
        XCTAssertTrue(commentMore.waitForExistence(timeout: 10), "Expected More on the first comment.")
        attachScreenshot("06-comments-sheet")
        // Verify More button on initial comment opens the shared action sheet.
        commentMore.tap()
        let replyFromMore = element("mobile.context.action.reply", in: app)
        let replyLabelMore = app.buttons["Reply"].firstMatch
        XCTAssertTrue(
            replyFromMore.waitForExistence(timeout: 4) || replyLabelMore.waitForExistence(timeout: 2),
            "Expected Reply action after tapping comment More button."
        )
        attachScreenshot("07-comment-actions-more")
        let cancelMore = app.buttons["Cancel"].firstMatch
        XCTAssertTrue(cancelMore.waitForExistence(timeout: 3), "Expected Cancel button on comment action sheet.")
        cancelMore.tap()
        XCTAssertTrue(cancelMore.waitForNonExistence(timeout: 12), "Expected comment action sheet to dismiss before long-press.")
        XCTAssertTrue(replyFromMore.waitForNonExistence(timeout: 12), "Expected Reply action to dismiss before long-press.")

        // Verify long-press on the same comment opens the same action sheet.
        let commentRow = waitForElement("notes.comment.t-1.c-1", in: app, timeout: 5)
        commentRow.press(forDuration: 0.8)
        let replyFromPress = element("mobile.context.action.reply", in: app)
        let replyLabelPress = app.buttons["Reply"].firstMatch
        XCTAssertTrue(
            replyFromPress.waitForExistence(timeout: 4) || replyLabelPress.waitForExistence(timeout: 2),
            "Expected Reply action after long-pressing comment."
        )
        attachScreenshot("07b-comment-actions-longpress")

        // Relaunch with rollback flag to verify standalone NativeNotesChrome works cleanly.
        let nativeApp = launch(arguments: ["native-chrome"])
        XCTAssertTrue(waitForElement("lab.badge.native", in: nativeApp).exists)
        XCTAssertTrue(waitForElement("notes.card.1", in: nativeApp).exists)
        attachScreenshot("08-native-chrome-rollback")
    }

    // MARK: - Toast launch presets & appearance / layout matrix

    func testToastLaunchPresets() {
        // Keep the presets visible through launch and accessibility snapshots.
        let standard = launch(arguments: ["toast-hold", "toast"])
        XCTAssertTrue(waitForElement("mobile.toast", in: standard).exists)
        XCTAssertTrue(waitForElement("mobile.toast.action", in: standard).exists)
        XCTAssertTrue(waitForElement("mobile.toast.close", in: standard).exists)
        attachScreenshot("09-preset-toast")
        // On iOS 18, element.tap() can try to scroll this fixed overlay into view.
        // Tap the actual on-screen Undo button without asking AX to scroll.
        let undo = standard.buttons["mobile.toast.action"].firstMatch
        XCTAssertEqual(undo.label, "Undo")
        XCTAssertTrue(undo.isEnabled)
        let button = undo.frame
        let viewport = standard.frame
        XCTAssertFalse(button.isEmpty)
        XCTAssertTrue(viewport.contains(button))
        standard.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: button.midX - viewport.minX, dy: button.midY - viewport.minY))
            .tap()
        XCTAssertTrue(element("mobile.toast", in: standard).waitForNonExistence(timeout: 5))

        let errorApp = launch(arguments: ["toast-hold", "toast-error"])
        XCTAssertTrue(waitForElement("mobile.toast", in: errorApp).exists)
        attachScreenshot("10-preset-toast-error")

        let largeApp = launch(arguments: ["toast-hold", "toast-large", "ax5"])
        XCTAssertTrue(waitForElement("mobile.toast", in: largeApp).exists)
        attachScreenshot("11-preset-toast-large-ax5")
    }

    func testAppearanceAndLayoutScreenshots() {
        let dark = launch(arguments: ["toast-hold", "dark", "toast"])
        XCTAssertTrue(waitForElement("notes.card.1", in: dark).exists)
        attachScreenshot("12-dark-light-check")

        let rtl = launch(arguments: ["toast-hold", "rtl", "toast"])
        XCTAssertTrue(waitForElement("notes.card.1", in: rtl).exists)
        attachScreenshot("13-rtl-layout")

        let compact320 = launch(arguments: ["toast-hold", "width-320", "toast-large"])
        XCTAssertTrue(waitForElement("mobile.toast", in: compact320).exists)
        attachScreenshot("14-fixed-width-320")

        let compact390 = launch(arguments: ["width-390"])
        XCTAssertTrue(waitForElement("notes.card.1", in: compact390).exists)
        attachScreenshot("14b-fixed-width-390")

        let compact430 = launch(arguments: ["width-430"])
        XCTAssertTrue(waitForElement("notes.card.1", in: compact430).exists)
        attachScreenshot("14c-fixed-width-430")

        let wide = launch(arguments: ["wide"])
        XCTAssertTrue(waitForElement("notes.card.1", in: wide).exists)
        attachScreenshot("15-wide-layout")

        let reduced = launch(arguments: ["toast-hold", "reduce-motion", "reduce-transparency", "toast"])
        XCTAssertTrue(waitForElement("mobile.toast", in: reduced).exists)
        attachScreenshot("16-reduced-motion-transparency")
    }
}
