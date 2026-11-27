import XCTest

/// Exercises the actual bundled React Native shell and its offline WKWebView editor.
final class NotesTests: XCTestCase {
    private var app: XCUIApplication!
    private let firstBodyText = "Одна мысль. Одна заметка."
    private let formattedBodyText = " И немного важного."
    private var expectedBodyText: String { firstBodyText + formattedBodyText }

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchEnvironment["DOOMPILE_UI_TESTING"] = "1"
    }

    private func launch(dark: Bool = false, reset: Bool = false) {
        app.launchArguments = ["--doompile-review", dark ? "--doompile-dark" : "--doompile-light"]
        if reset { app.launchArguments.append("--doompile-reset") }
        app.launch()
        waitForInteraction(app.buttons["create-note"])
    }

    private func waitForInteraction(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 45))
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true AND hittable == true"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 15), .completed)
        XCTAssertFalse(app.staticTexts["redbox-error"].exists)
    }

    private func capture(_ name: String, fullScreen: Bool = false) {
        let attachment = XCTAttachment(screenshot: fullScreen ? XCUIScreen.main.screenshot() : app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func titleField() -> XCUIElement {
        let field = app.descendants(matching: .any).matching(identifier: "note-title").firstMatch
        // RN macOS puts the test ID on the scroll wrapper around NSTextView.
#if os(macOS)
        return field.descendants(matching: .textView).firstMatch
#else
        return field
#endif
    }

    private func assertBodyEquals(_ expected: String, file: StaticString = #filePath, line: UInt = #line) {
        let body = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Текст заметки")).firstMatch
        XCTAssertTrue(body.waitForExistence(timeout: 15), file: file, line: line)
        let exact = XCTNSPredicateExpectation(predicate: NSPredicate { element, _ in
            guard let value = (element as? XCUIElement)?.value as? String else { return false }
            return value.trimmingCharacters(in: .whitespacesAndNewlines) == expected
        }, object: body)
        XCTAssertEqual(XCTWaiter.wait(for: [exact], timeout: 10), .completed,
                       "Expected exact body: \(expected); actual AX value: \(String(describing: body.value))", file: file, line: line)
    }

    private func openCreatedNote() {
        if !titleField().exists {
            let note = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "С чистого листа")).firstMatch
            XCTAssertTrue(note.waitForExistence(timeout: 10))
            note.tap()
        }
        XCTAssertTrue(titleField().waitForExistence(timeout: 10))
        assertBodyEquals(expectedBodyText)
    }

    func testAuthenticationScreen() {
        app.launchArguments = ["--doompile-light"]
        app.launch()
        let action = app.buttons["auth-action-0"]
        waitForInteraction(action)
        capture("authentication-light")
        app.terminate()
        app.launchArguments = ["--doompile-dark"]
        app.launch()
        waitForInteraction(action)
        capture("authentication-dark")
    }

#if os(macOS)
    func testMacMenus() {
        launch(reset: true)
        let applicationMenu = app.menuBars.menuBarItems["Doompile"]
        XCTAssertTrue(applicationMenu.waitForExistence(timeout: 10))
        applicationMenu.click()
        capture("mac-application-menu", fullScreen: true)
        app.typeKey(.escape, modifierFlags: [])
        let editMenu = app.menuBars.menuBarItems["Правка"]
        XCTAssertTrue(editMenu.exists)
        editMenu.click()
        capture("mac-edit-menu", fullScreen: true)
        app.typeKey(.escape, modifierFlags: [])
    }
#endif

    func testMinimalNotebookAndEditorPersist() {
        launch(reset: true)
        capture("notes-empty-light")
        app.buttons["create-note"].tap()
        let title = titleField()
        XCTAssertTrue(title.waitForExistence(timeout: 15))
        title.tap()
        title.typeText("С чистого листа")
        XCTAssertEqual(titleField().value as? String, "С чистого листа")
        // aria-pressed maps to CheckBox on macOS and Button on iOS.
        let bold = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Жирный")).firstMatch
        XCTAssertTrue(bold.waitForExistence(timeout: 20))
        let text = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Текст заметки")).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 10))
        let emptyBody = (text.value as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        XCTAssertEqual(emptyBody, "", "Typing a title must not write into the body")
        waitForInteraction(text)
        text.tap()
        app.typeText(firstBodyText)
        assertBodyEquals(firstBodyText)
        // Selecting bold and entering a second phrase verifies a real WYSIWYG transaction.
        bold.tap()
        waitForInteraction(text)
        app.typeText(formattedBodyText)
        assertBodyEquals(expectedBodyText)
        let saved = app.descendants(matching: .any).matching(identifier: "save-status")
            .matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "Сохранено", "Сохранено")).firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 15))
        capture("note-editor-light")
        app.terminate()
        launch()
        capture("notes-list-light")
        openCreatedNote()
        XCTAssertEqual(titleField().value as? String, "С чистого листа")
        capture("note-restored-light")
        app.terminate()
        launch(dark: true)
        capture("notes-list-dark")
        openCreatedNote()
        capture("note-editor-dark")
        app.buttons["delete-note"].tap()
        XCTAssertTrue(app.buttons["undo-delete"].waitForExistence(timeout: 10))
        capture("note-delete-undo")
        app.buttons["undo-delete"].tap()
        openCreatedNote()
        XCTAssertEqual(titleField().value as? String, "С чистого листа")
        let longTitle = titleField()
        longTitle.tap()
        longTitle.typeText(" — очень длинное название заметки, которое занимает несколько строк и остаётся полностью доступным при открытой клавиатуре")
        let restoredText = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Текст заметки")).firstMatch
        waitForInteraction(restoredText)
        restoredText.tap()
        app.typeText(" Продолжаем писать даже с длинным названием.")
        let continued = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value CONTAINS %@ OR label CONTAINS %@", "Продолжаем писать", "Продолжаем писать"),
            object: restoredText
        )
        XCTAssertEqual(XCTWaiter.wait(for: [continued], timeout: 10), .completed)
        capture("note-long-title-and-keyboard-dark")
        app.terminate()
        launch(dark: true, reset: true)
        capture("notes-empty-dark")
    }
}
