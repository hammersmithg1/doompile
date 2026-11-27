import XCTest
import CoreGraphics
import ImageIO
#if os(macOS)
import AppKit
#endif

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
        app.launchEnvironment["DOOMPILE_REVIEW_STORAGE_KEY"] = "doompile:v2:https://review.invalid:\(UUID().uuidString.lowercased())"
    }

    private func launch(dark: Bool = false, reset: Bool = false) {
        app.launchArguments = ["--doompile-review", dark ? "--doompile-dark" : "--doompile-light"]
        if reset { app.launchArguments.append("--doompile-reset") }
        app.launch()
        waitForInteraction(app.buttons["create-note"])
        waitForBrandImage()
    }

    private func waitForInteraction(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 45))
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true AND hittable == true"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 15), .completed)
        XCTAssertFalse(app.staticTexts["redbox-error"].exists)
    }

#if os(macOS)
    private func pasteText(_ text: String) {
        // XCTest's Unicode Hex Input substituted Cyrillic in WKWebView. Keep
        // exact Unicode fixtures through the app's real Paste command; the
        // editor also has an explicit keyboard probe and native title typing.
        NSPasteboard.general.clearContents()
        XCTAssertTrue(NSPasteboard.general.setString(text, forType: .string))
        app.typeKey("v", modifierFlags: .command)
    }
#endif

    private func capture(_ name: String, fullScreen: Bool = false) {
        let attachment = XCTAttachment(screenshot: fullScreen ? XCUIScreen.main.screenshot() : app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// AX existence does not establish that React Native has painted the bundled image.
    /// Require glyph/background contrast across the whole wordmark: a centered blank
    /// square can have global contrast while both outside thirds are still empty.
    private func wordmarkContrast(_ screenshot: XCUIScreenshot) -> [Int]? {
        guard let source = CGImageSourceCreateWithData(screenshot.pngRepresentation as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
              image.width >= 40, image.height >= 8 else { return nil }
        let width = image.width
        let height = image.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let rendered = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress, width: width, height: height,
                bitsPerComponent: 8, bytesPerRow: width * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height)))
            return true
        }
        guard rendered else { return nil }
        return (0..<3).map { third in
            var minLuminance = 255, maxLuminance = 0, minAlpha = 255, maxAlpha = 0
            for y in 0..<height {
                for x in (width * third / 3)..<(width * (third + 1) / 3) {
                    let offset = (y * width + x) * 4
                    let luminance = (77 * Int(pixels[offset]) + 150 * Int(pixels[offset + 1]) + 29 * Int(pixels[offset + 2])) / 256
                    minLuminance = min(minLuminance, luminance)
                    maxLuminance = max(maxLuminance, luminance)
                    minAlpha = min(minAlpha, Int(pixels[offset + 3]))
                    maxAlpha = max(maxAlpha, Int(pixels[offset + 3]))
                }
            }
            return max(maxLuminance - minLuminance, maxAlpha - minAlpha)
        }
    }

    private func waitForBrandImage(file: StaticString = #filePath, line: UInt = #line) {
#if os(iOS)
        let wordmark = app.images["Doompile"].firstMatch
        var contrast: [Int]?
        let painted = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard wordmark.exists, !wordmark.frame.isEmpty else { return false }
            contrast = self.wordmarkContrast(wordmark.screenshot())
            return contrast?.allSatisfy { $0 >= 48 } == true
        }, object: nil)
        let result = XCTWaiter.wait(for: [painted], timeout: 15)
        if result != .completed {
            capture("brand-image-not-painted")
            if wordmark.exists {
                let image = XCTAttachment(screenshot: wordmark.screenshot())
                image.name = "brand-image-crop"
                image.lifetime = .keepAlways
                add(image)
            }
            let diagnostics = XCTAttachment(string: "Wordmark contrast by thirds: \(String(describing: contrast))\n\(app.debugDescription)")
            diagnostics.name = "brand-image-diagnostics"
            diagnostics.lifetime = .keepAlways
            add(diagnostics)
        }
        XCTAssertEqual(result, .completed, "The visible wordmark must contain rendered glyphs in each third", file: file, line: line)
#endif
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

    private func assertBodyEquals(_ expected: String, label: String = "Текст заметки", file: StaticString = #filePath, line: UInt = #line) {
        let body = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
        XCTAssertTrue(body.waitForExistence(timeout: 45), file: file, line: line)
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

    private func reviewHistory(_ theme: String) {
        let title = titleField()
#if os(iOS)
        // A restored UITextView starts with its insertion point at zero.
        // Tap after the last glyph on the first line before appending text.
        title.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.35)).tap()
#else
        title.tap()
#endif
        title.typeText(" — правка")
        XCTAssertEqual(titleField().value as? String, "С чистого листа — правка")
        waitForInteraction(app.buttons["note-history"])
        app.buttons["note-history"].tap()
        let previous = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label ENDSWITH %@", "history-version-", ". С чистого листа")).firstMatch
        waitForInteraction(previous)
        capture("history-list-\(theme)")
        previous.tap()
        assertBodyEquals(expectedBodyText, label: "Текст версии")
        capture("history-version-\(theme)")
        waitForInteraction(app.buttons["history-diff"])
        app.buttons["history-diff"].tap()
        let changes = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ OR value BEGINSWITH %@", "Относительно текущей заметки", "Относительно текущей заметки")).firstMatch
        XCTAssertTrue(changes.waitForExistence(timeout: 15))
        for expectedTitle in ["Добавлено: С чистого листа", "Убрано: С чистого листа — правка"] {
            let line = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR value == %@", expectedTitle, expectedTitle)).firstMatch
            XCTAssertTrue(line.waitForExistence(timeout: 10))
        }
        capture("history-diff-\(theme)")
        waitForInteraction(app.buttons["history-restore"])
        app.buttons["history-restore"].tap()
        XCTAssertTrue(titleField().waitForExistence(timeout: 15))
        XCTAssertEqual(titleField().value as? String, "С чистого листа")
        assertBodyEquals(expectedBodyText)
        capture("history-restored-\(theme)")
    }

    func testAuthenticationScreen() {
        app.launchArguments = ["--doompile-light"]
        app.launch()
        let action = app.buttons["auth-action-0"]
        waitForInteraction(action)
        waitForBrandImage()
        capture("authentication-light")
        app.terminate()
        app.launchArguments = ["--doompile-dark"]
        app.launch()
        waitForInteraction(action)
        waitForBrandImage()
        capture("authentication-dark")
    }

    func testEmptyVersionHistory() {
        for dark in [false, true] {
            launch(dark: dark, reset: true)
            app.buttons["create-note"].tap()
            waitForInteraction(app.buttons["note-history"])
            app.buttons["note-history"].tap()
            let message = "Предыдущих версий пока нет. Здесь появятся сохранённые изменения."
            let empty = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR value == %@", message, message)).firstMatch
            XCTAssertTrue(empty.waitForExistence(timeout: 15))
            XCTAssertGreaterThanOrEqual(app.buttons["history-current"].frame.width, 200)
            capture(dark ? "history-empty-dark" : "history-empty-light")
            app.terminate()
        }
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
        // A new account has no cache file. Its first read must work without a
        // preparatory write; retain this namespace for every following relaunch.
        launch()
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
#if os(macOS)
        app.typeText("keyboard")
        assertBodyEquals("keyboard")
        app.typeKey("a", modifierFlags: .command)
        pasteText(firstBodyText)
#else
        app.typeText(firstBodyText)
#endif
        assertBodyEquals(firstBodyText)
#if os(macOS)
        // Paste plain text, then format the exact selected suffix through the
        // visible toolbar. Paste does not use the editor's stored typing marks.
        waitForInteraction(text)
        pasteText(formattedBodyText)
        for _ in formattedBodyText { app.typeKey(.leftArrow, modifierFlags: .shift) }
        bold.tap()
        app.typeKey(.rightArrow, modifierFlags: [])
#else
        // Selecting bold and entering a second phrase verifies a real WYSIWYG transaction.
        bold.tap()
        waitForInteraction(text)
        app.typeText(formattedBodyText)
#endif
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
        reviewHistory("light")
        app.terminate()
        launch(dark: true)
        capture("notes-list-dark")
        openCreatedNote()
        capture("note-editor-dark")
        reviewHistory("dark")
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
        let continuation = " Продолжаем писать даже с длинным названием."
#if os(macOS)
        pasteText(continuation)
#else
        app.typeText(continuation)
#endif
        let expectedContinuation = continuation.trimmingCharacters(in: .whitespacesAndNewlines)
        let continued = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value CONTAINS %@ OR label CONTAINS %@", expectedContinuation, expectedContinuation),
            object: restoredText
        )
        XCTAssertEqual(XCTWaiter.wait(for: [continued], timeout: 10), .completed)
        capture("note-long-title-and-keyboard-dark")
        app.terminate()
        launch(dark: true, reset: true)
        capture("notes-empty-dark")
    }
}
