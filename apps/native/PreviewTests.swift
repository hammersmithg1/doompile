import XCTest
import CoreGraphics
#if os(macOS)
import AppKit
#endif

/// Small, independently selectable checks for the cached native preview runner.
/// Uses the production UI with a disposable, offline review storage namespace.
final class PreviewTests: XCTestCase {
    private var app: XCUIApplication!
    private var startedAt = Date()

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
        startedAt = Date()
        app = XCUIApplication()
        app.launchEnvironment["DOOMPILE_UI_TESTING"] = "1"
        app.launchEnvironment["DOOMPILE_REVIEW_STORAGE_KEY"] = "doompile:v2:https://preview.invalid:\(UUID().uuidString.lowercased())"
    }

    override func tearDown() {
        if (testRun?.failureCount ?? 0) > 0, app.state == .runningForeground {
            capture("preview-failure")
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "preview-failure-accessibility"
            tree.lifetime = .keepAlways
            add(tree)
        }
        let timing = XCTAttachment(string: String(format: "Elapsed: %.2f seconds", Date().timeIntervalSince(startedAt)))
        timing.name = "preview-duration"
        timing.lifetime = .keepAlways
        add(timing)
        app.terminate()
        super.tearDown()
    }

    private func control(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func document() -> XCUIElement {
        app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", "Текст заметки")).firstMatch
    }

    private func command(_ label: String) -> XCUIElement {
        app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func require(_ element: XCUIElement, _ description: String,
                         timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) {
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            element.exists && element.isEnabled && element.isHittable
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: timeout), .completed,
                       "Preview did not expose \(description)", file: file, line: line)
        XCTAssertFalse(control("redbox-error").exists, "React Native reported an error", file: file, line: line)
    }

    private func launch(dark: Bool, reset: Bool = false, awaitDailyEditor: Bool = true) {
        app.launchArguments = ["--doompile-review", dark ? "--doompile-dark" : "--doompile-light"]
        if reset { app.launchArguments.append("--doompile-reset") }
        app.launch()
        require(control("nav-daily"), "Daily navigation")
        if awaitDailyEditor { require(document(), "the bundled daily editor") }
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func enter(_ text: String, in field: XCUIElement) {
#if os(macOS)
        // Exercise the app's real Paste command. XCTest's macOS Unicode Hex
        // Input can substitute Cyrillic when typing into WKWebView directly.
        NSPasteboard.general.clearContents()
        XCTAssertTrue(NSPasteboard.general.setString(text, forType: .string))
        app.typeKey("v", modifierFlags: .command)
#else
        dismissKeyboardIntroduction()
        field.typeText(text)
#endif
    }

#if os(iOS)
    private func dismissKeyboardIntroduction() {
        let introduction = app.staticTexts.matching(NSPredicate(
            format: "label CONTAINS[c] %@ OR (label CONTAINS[c] %@ AND label CONTAINS[c] %@)",
            "Speed up your typing", "пальцем", "букв"
        )).firstMatch
        guard introduction.waitForExistence(timeout: 1) else { return }
        let proceed = app.buttons.matching(NSPredicate(
            format: "label == %@ OR label == %@", "Continue", "Продолжить"
        )).firstMatch
        require(proceed, "the keyboard introduction Continue button")
        proceed.tap()
        let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            !introduction.exists
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 8), .completed,
                       "The system keyboard introduction must close before typing")
    }
#endif

    private func normalized(_ text: String) -> String {
        text.components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }.joined(separator: " ")
    }

    private func assertDocument(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
        let field = document()
        require(field, "the note document", file: file, line: line)
        let exact = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard let value = field.value as? String else { return false }
            return self.normalized(value) == self.normalized(text)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [exact], timeout: 8), .completed,
                       "Expected preview document: \(text); actual: \(String(describing: field.value))",
                       file: file, line: line)
    }

    private func waitForSaved() {
        let saved = app.descendants(matching: .any).matching(identifier: "save-status")
            .matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "Сохранено", "Сохранено")).firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 8), "The preview note must be saved before relaunch")
    }

    private func dayKey() -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: Date())
    }

    private func reveal(_ target: XCUIElement, in feed: XCUIElement) {
        XCTAssertTrue(target.waitForExistence(timeout: 8), "The expected daily control is missing")
        XCTAssertTrue(feed.waitForExistence(timeout: 8), "The native daily scroll view is missing")
#if os(macOS)
        let maxScrolls = 8
#else
        let maxScrolls = 40
#endif
        for _ in 0..<maxScrolls {
#if os(macOS)
            let viewport = feed.frame.intersection(app.windows.firstMatch.frame)
#else
            let viewport = feed.frame.intersection(app.frame)
#endif
            if !target.frame.isEmpty && !viewport.isEmpty && viewport.insetBy(dx: -1, dy: -1).contains(target.frame) {
                require(target, "a fully visible daily control", timeout: 5)
                return
            }
            XCTAssertFalse(viewport.isEmpty, "The daily scroll view must have a visible viewport")
#if os(macOS)
            feed.scroll(byDeltaX: 0, deltaY: target.frame.midY > viewport.midY ? -120 : 120)
#else
            let start = app.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: viewport.midX - app.frame.minX,
                                     dy: viewport.midY - app.frame.minY))
            let delta: CGFloat = target.frame.midY > viewport.midY ? -32 : 32
            start.press(forDuration: 0.05,
                        thenDragTo: start.withOffset(CGVector(dx: 0, dy: delta)),
                        withVelocity: .slow, thenHoldForDuration: 0.2)
#endif
        }
        XCTFail("The daily control did not become fully visible after bounded scrolling")
    }

    func testDailyPreview() {
        let thought = "Идея для следующего шага"
        launch(dark: false, reset: true)
        let day = dayKey()
        capture("preview-daily-empty-light")

        let composer = control("daily-composer")
        require(composer, "the quick capture input")
        composer.tap()
        enter(thought, in: composer)
        let typed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            (composer.value as? String) == thought
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [typed], timeout: 5), .completed,
                       "Quick capture must preserve its exact Unicode input")
        require(app.buttons["send-capture"], "the Send button")
        capture("preview-daily-draft-light")
        app.buttons["send-capture"].tap()
        let cleared = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            composer.exists && ((composer.value as? String) == "" || composer.value == nil)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [cleared], timeout: 5), .completed,
                       "Sending must clear the quick capture input")

        let captureRow = app.buttons.matching(NSPredicate(format: "label == %@", thought)).firstMatch
        let dailyHeader = app.buttons["daily-open-note-\(day)"]
#if os(macOS)
        let feed = app.scrollViews.containing(.button, identifier: "daily-open-note-\(day)").firstMatch
#else
        let feed = control("daily-scroll")
#endif
        reveal(captureRow, in: feed)
        capture("preview-daily-light")
        reveal(dailyHeader, in: feed)
        dailyHeader.tap()
        assertDocument(thought)
        require(command("Добавить блок"), "the full note toolbar")
        waitForSaved()
        capture("preview-daily-document-light")

        app.terminate()
        launch(dark: true)
        reveal(captureRow, in: feed)
        XCTAssertEqual(captureRow.label, thought, "The exact quick capture must survive app restart")
        capture("preview-daily-dark")
    }

    func testEditorPreview() {
        let title = "Следующий шаг"
        let text = title + "\nОдна заметка. Одна хорошая идея."
        launch(dark: false, reset: true, awaitDailyEditor: false)
        control("nav-notes").tap()
        require(app.buttons["create-note"], "Create note")
        capture("preview-notes-empty-light")
        app.buttons["create-note"].tap()
        let field = document()
        require(field, "the new note editor")
        field.tap()
        enter(text, in: field)
        assertDocument(text)
        require(command("Добавить блок"), "the sticky editor toolbar")
        waitForSaved()
        capture("preview-editor-light")

        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        control("nav-notes").tap()
        let note = app.buttons.matching(NSPredicate(format: "label == %@", title)).firstMatch
        require(note, "the saved note in Notes")
        capture("preview-notes-dark")
        note.tap()
        assertDocument(text)
        require(command("Добавить блок"), "the restored editor toolbar")
        capture("preview-editor-dark")
    }
}
