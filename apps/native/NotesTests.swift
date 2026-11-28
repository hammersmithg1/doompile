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

    private func documentField(_ label: String = "Текст заметки") -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func normalized(_ text: String) -> String {
        // WKWebView includes a checkbox's accessible label in the TextView AX
        // value as well as its actual task text. Compare document text once.
        let document = text.components(separatedBy: .newlines).filter {
            !$0.replacingOccurrences(of: "\u{FFFC}", with: "").hasPrefix("Выполнено: ")
        }.joined(separator: "\n")
        return document.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
    }

    private func assertBodyEquals(_ expected: String, label: String = "Текст заметки", file: StaticString = #filePath, line: UInt = #line) {
        let body = documentField(label)
        XCTAssertTrue(body.waitForExistence(timeout: 45), file: file, line: line)
        let exact = XCTNSPredicateExpectation(predicate: NSPredicate { element, _ in
            guard let value = (element as? XCUIElement)?.value as? String else { return false }
            return self.normalized(value) == self.normalized(expected)
        }, object: body)
        XCTAssertEqual(XCTWaiter.wait(for: [exact], timeout: 12), .completed,
                       "Expected document: \(expected); actual AX value: \(String(describing: body.value))", file: file, line: line)
    }

    private var originalDocument: String { "С чистого листа\n" + expectedBodyText }

    private func enterText(_ text: String) {
#if os(macOS)
        pasteText(text)
#else
        app.typeText(text)
#endif
    }

    private func openCreatedNote() {
        if !documentField().exists {
            let note = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "С чистого листа")).firstMatch
            waitForInteraction(note)
            note.tap()
        }
        assertBodyEquals(originalDocument)
    }

    private func replaceDocument(_ value: String, previous: String) {
        let text = documentField()
        waitForInteraction(text)
#if os(macOS)
        text.tap()
        app.typeKey("a", modifierFlags: .command)
        pasteText(value)
#else
        // The document's bottom padding maps taps after the final glyph to its end.
        text.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.95)).tap()
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: previous.count + 4))
        assertBodyEquals("")
        app.typeText(value)
#endif
        assertBodyEquals(value)
    }

    private func reviewHistory(_ theme: String) {
        let changed = "С чистого листа — правка\n" + expectedBodyText
        replaceDocument(changed, previous: originalDocument)
        waitForInteraction(app.buttons["note-history"])
        app.buttons["note-history"].tap()
        let previous = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label ENDSWITH %@", "history-version-", ". С чистого листа")).firstMatch
        waitForInteraction(previous)
        capture("history-list-\(theme)")
        previous.tap()
        assertBodyEquals(originalDocument, label: "Текст версии")
        capture("history-version-\(theme)")
        waitForInteraction(app.buttons["history-diff"])
        app.buttons["history-diff"].tap()
        for expectedTitle in ["Добавлено: С чистого листа", "Убрано: С чистого листа — правка"] {
            let line = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR value == %@", expectedTitle, expectedTitle)).firstMatch
            XCTAssertTrue(line.waitForExistence(timeout: 10))
        }
        capture("history-diff-\(theme)")
        app.buttons["history-restore"].tap()
        assertBodyEquals(originalDocument)
        capture("history-restored-\(theme)")
    }

    func testAuthenticationScreen() {
        app.launchArguments = ["--doompile-light"]
        app.launch()
        waitForInteraction(app.buttons["auth-action-0"])
        waitForBrandImage()
        capture("authentication-light")
        app.terminate()
        app.launchArguments = ["--doompile-dark"]
        app.launch()
        waitForInteraction(app.buttons["auth-action-0"])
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
        launch()
        capture("notes-empty-light")
        app.buttons["create-note"].tap()
        let text = documentField()
        waitForInteraction(text)
        let bold = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Жирный")).firstMatch
        XCTAssertFalse(bold.exists, "Tools only appear for a selected fragment")
        text.tap()
#if os(macOS)
        app.typeText("keyboard")
        assertBodyEquals("keyboard")
        app.typeKey("a", modifierFlags: .command)
#endif
        enterText(originalDocument)
        assertBodyEquals(originalDocument)
        capture("one-document-keyboard-light")
#if os(macOS)
        app.typeKey(.downArrow, modifierFlags: .command)
        for _ in formattedBodyText { app.typeKey(.leftArrow, modifierFlags: .shift) }
#else
        // Select a word in the first body line through the real touch interaction.
        text.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 100, dy: 100)).doubleTap()
#endif
        waitForInteraction(bold)
        capture("selection-formatting-light")
        bold.tap()
#if os(macOS)
        app.typeKey(.rightArrow, modifierFlags: [])
#else
        text.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.95)).tap()
#endif
        assertBodyEquals(originalDocument)
        let saved = app.descendants(matching: .any).matching(identifier: "save-status")
            .matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "Сохранено", "Сохранено")).firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 15))
        capture("note-editor-light")
        app.terminate()
        launch()
        capture("notes-list-light")
        openCreatedNote()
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
        assertBodyEquals(originalDocument)
        let longDocument = "С чистого листа — очень длинная первая строка заметки, которая занимает несколько строк и прокручивается вместе со всем документом\n" + expectedBodyText + "\nПродолжаем писать с открытой клавиатурой."
        replaceDocument(longDocument, previous: originalDocument)
        capture("long-first-block-keyboard-dark")
        app.terminate()
        launch(dark: true, reset: true)
        capture("notes-empty-dark")
    }

    private func command(_ label: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func swipeAnchor(_ anchor: XCUIElement, dx: CGFloat, captureName: String) {
        let start = anchor.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        // XCTest preserves a screen recording of this real drag. Extract its
        // intermediate frames for review without concurrent automation calls.
        start.press(forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: dx, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.7)
        capture(captureName.replacingOccurrences(of: "intermediate", with: "gesture-ended"))
    }

    private func scrollToCommand(_ label: String) -> XCUIElement {
        let target = command(label)
        let menu = command("Команды блока")
        for _ in 0..<8 {
            if target.exists && target.isHittable { return target }
#if os(macOS)
            menu.scroll(byDeltaX: 0, deltaY: -60)
#else
            let start = menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
            let end = menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
            start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.2)
#endif
        }
        waitForInteraction(target)
        return target
    }

    func testSlashCommandsAndAnchorIndentation() {
        for dark in [false, true] {
            let theme = dark ? "dark" : "light"
            launch(dark: dark, reset: true)
            app.buttons["create-note"].tap()
            let text = documentField()
            waitForInteraction(text)
            text.tap()
            enterText("Документ из блоков")
            assertBodyEquals("Документ из блоков")
            app.typeText("\n")
            enterText("/h2")
            let heading = command("Заголовок 2")
            waitForInteraction(heading)
            capture("slash-filter-\(theme)")
            heading.tap()
            enterText("Планы")
            assertBodyEquals("Документ из блоков\nПланы")
            app.typeText("\n")
            enterText("/todo")
            let task = command("Чек-лист")
            waitForInteraction(task)
            task.tap()
            enterText("Собрать идеи")
            assertBodyEquals("Документ из блоков\nПланы\nСобрать идеи")
            app.typeText("\n\n")
            enterText("Строка с отступом")
            assertBodyEquals("Документ из блоков\nПланы\nСобрать идеи\nСтрока с отступом")
            let anchor = command("Блок: Строка с отступом")
            waitForInteraction(anchor)
            let initialX = anchor.frame.minX
            swipeAnchor(anchor, dx: 64, captureName: "anchor-right-intermediate-\(theme)")
            let indented = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in anchor.exists && anchor.frame.minX > initialX + 12 }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [indented], timeout: 10), .completed)
            capture("anchor-right-committed-\(theme)")
            swipeAnchor(anchor, dx: -36, captureName: "anchor-left-intermediate-\(theme)")
            let outdented = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in anchor.exists && abs(anchor.frame.minX - initialX) < 4 }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [outdented], timeout: 10), .completed)
            anchor.tap()
            capture("block-menu-\(theme)")
            let quote = scrollToCommand("Цитата")
            capture("block-menu-scrolled-\(theme)")
            quote.tap()
            assertBodyEquals("Документ из блоков\nПланы\nСобрать идеи\nСтрока с отступом")
            capture("blocks-\(theme)")
            app.terminate()
        }
    }
}
