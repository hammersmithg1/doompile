import XCTest
import CoreGraphics
import ImageIO
#if os(iOS)
import UIKit
#endif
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

    private func launch(dark: Bool = false, reset: Bool = false, notes: Bool = true) {
        app.launchArguments = ["--doompile-review", dark ? "--doompile-dark" : "--doompile-light"]
        if reset { app.launchArguments.append("--doompile-reset") }
        app.launch()
#if os(iOS)
        // The first snapshot on a cold Simulator can take over 15 s even
        // with Daily on screen. Resolve just the navigation button.
        waitForInteraction(app.buttons["nav-daily"], readyTimeout: 40)
#else
        waitForInteraction(control("nav-daily"))
#endif
        if notes {
            control("nav-notes").tap()
            waitForInteraction(app.buttons["create-note"])
        } else {
            // Native navigation paints before the embedded WebView is ready.
            // Capture Daily only after its real editor exposes the document.
#if os(iOS)
            // In 51935933182 the cold WebKit process recovered 47s after
            // navigation appeared. Only the launch wait needs that headroom.
            waitForInteraction(documentField(), existenceTimeout: 60)
#else
            waitForInteraction(documentField())
#endif
        }
    }

    private func control(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func noteAction(_ identifier: String) {
        let action = app.buttons[identifier]
        if !action.exists || !action.isHittable {
            waitForInteraction(app.buttons["note-more"])
            app.buttons["note-more"].tap()
        }
        waitForInteraction(action)
        action.tap()
    }

    private func returnToPage(_ page: String) {
#if os(macOS)
        let destination = control("nav-\(page)")
        waitForInteraction(destination)
        destination.tap()
#else
        app.buttons["back-to-notes"].tap()
#endif
    }

    private func waitForInteraction(_ element: XCUIElement, readyTimeout: TimeInterval = 15,
                                    existenceTimeout: TimeInterval = 45) {
        XCTAssertTrue(element.waitForExistence(timeout: existenceTimeout))
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true AND hittable == true"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: readyTimeout), .completed)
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

    private func decodedImage(_ screenshot: XCUIScreenshot) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(screenshot.pngRepresentation as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }

    /// AX existence does not establish that React Native has painted the bundled image.
    /// Require glyph/background contrast across the whole wordmark: a centered blank
    /// square can have global contrast while both outside thirds are still empty.
    private func wordmarkContrast(_ image: CGImage?, minimumWidth: Int = 40) -> [Int]? {
        guard let image, image.width >= max(3, minimumWidth), image.height >= 8 else { return nil }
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
        let bounds = app.frame
        var crop: CGImage?
        var pixels = CGRect.zero
        var contrast: [Int]?
        let painted = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            // On a cold launch RN can replace the AX image between resolving it
            // and taking its screenshot. Read its geometry once, then sample the
            // actual pixels of the stable application window.
            guard let frame = try? wordmark.snapshot().frame, !frame.isEmpty,
                  !bounds.isEmpty, bounds.contains(frame),
                  let screen = self.decodedImage(self.app.screenshot()) else { return false }
            let sx = CGFloat(screen.width) / bounds.width, sy = CGFloat(screen.height) / bounds.height
            pixels = CGRect(x: ((frame.minX - bounds.minX) * sx).rounded(),
                            y: ((frame.minY - bounds.minY) * sy).rounded(),
                            width: (frame.width * sx).rounded(), height: (frame.height * sy).rounded())
            let extent = CGRect(x: 0, y: 0, width: CGFloat(screen.width), height: CGFloat(screen.height))
            guard !pixels.isEmpty, extent.contains(pixels) else { return false }
            crop = screen.cropping(to: pixels)
            contrast = self.wordmarkContrast(crop)
            return contrast?.allSatisfy { $0 >= 48 } == true
        }, object: nil)
        let result = XCTWaiter.wait(for: [painted], timeout: 15)
        if result != .completed {
            capture("brand-image-not-painted")
            if let crop {
                let image = XCTAttachment(image: UIImage(cgImage: crop))
                image.name = "brand-image-crop"
                image.lifetime = .keepAlways
                add(image)
            }
            let diagnostics = XCTAttachment(string: "Wordmark crop \(pixels), contrast by thirds: \(String(describing: contrast))\n\(app.debugDescription)")
            diagnostics.name = "brand-image-diagnostics"
            diagnostics.lifetime = .keepAlways
            add(diagnostics)
        }
        XCTAssertEqual(result, .completed, "The visible wordmark must contain rendered glyphs in each third", file: file, line: line)
#endif
    }

#if os(macOS)
    private func lightBackgroundSample(_ screenshot: XCUIScreenshot) -> [UInt8]? {
        guard let source = CGImageSourceCreateWithData(screenshot.pngRepresentation as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
              let sample = image.cropping(to: CGRect(x: CGFloat(image.width) / 25, y: CGFloat(image.height) / 2, width: 1, height: 1)) else { return nil }
        var pixels = [UInt8](repeating: 0, count: 4)
        let rendered = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: 1, height: 1,
                                          bitsPerComponent: 8, bytesPerRow: 4,
                                          space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue) else { return false }
            context.draw(sample, in: CGRect(x: 0, y: 0, width: 1, height: 1))
            return true
        }
        guard rendered, (77 * Int(pixels[0]) + 150 * Int(pixels[1]) + 29 * Int(pixels[2])) / 256 >= 200 else { return nil }
        return Array(pixels.prefix(3))
    }

    private func waitForLightAppearance(_ toggle: XCUIElement) {
        var previousSample: [UInt8]?
        let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard toggle.exists else { return false }
            let isOff: Bool
            if let number = toggle.value as? NSNumber {
                isOff = !number.boolValue
            } else if let text = toggle.value as? String {
                isOff = ["0", "false", "off", "unchecked"].contains(text.lowercased())
            } else {
                isOff = false
            }
            guard isOff, let sample = self.lightBackgroundSample(self.app.screenshot()) else {
                previousSample = nil
                return false
            }
            if let previousSample, previousSample == sample { return true }
            previousSample = sample
            return false
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 15), .completed,
                       "The theme switch must be off and the light background stable before capture")
    }

    private func waitForLightNavigationInk() {
        let navigationIcon = control("desktop-toggle-sidebar")
        var contrast: [Int]?
        let ink = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard navigationIcon.exists, !navigationIcon.frame.isEmpty else { return false }
            // The desktop chrome button is 36pt wide; one pixel per third is
            // sufficient here. Keep the larger default for the brand wordmark.
            contrast = self.wordmarkContrast(self.decodedImage(navigationIcon.screenshot()), minimumWidth: 3)
            // On a light button, the pale stale template has almost no contrast;
            // the correctly re-tinted sidebar icon has contrasting dark ink.
            return contrast?.contains { $0 >= 96 } == true
        }, object: nil)
        let result = XCTWaiter.wait(for: [ink], timeout: 15)
        if result != .completed {
            capture("light-navigation-ink-not-painted")
            if navigationIcon.exists {
                let crop = XCTAttachment(screenshot: navigationIcon.screenshot())
                crop.name = "light-navigation-ink-crop"
                crop.lifetime = .keepAlways
                add(crop)
            }
            let diagnostics = XCTAttachment(string:
                "Navigation frame: \(navigationIcon.frame)\nContrast by thirds: \(String(describing: contrast))\n\(app.debugDescription)")
            diagnostics.name = "light-navigation-ink-diagnostics"
            diagnostics.lifetime = .keepAlways
            add(diagnostics)
        }
        XCTAssertEqual(result, .completed,
                       "The existing navigation icon must repaint with contrasting ink after dark-to-light; frame=\(navigationIcon.frame), contrast=\(String(describing: contrast))")
    }
#endif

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

    private func assertBodyContains(_ fragments: [String], label: String = "Текст заметки", file: StaticString = #filePath, line: UInt = #line) {
        let body = documentField(label)
        XCTAssertTrue(body.waitForExistence(timeout: 45), file: file, line: line)
        let contains = XCTNSPredicateExpectation(predicate: NSPredicate { element, _ in
            guard let value = (element as? XCUIElement)?.value as? String else { return false }
            return fragments.allSatisfy { self.normalized(value).contains(self.normalized($0)) }
        }, object: body)
        XCTAssertEqual(XCTWaiter.wait(for: [contains], timeout: 12), .completed, "The daily document must retain its task, body and quick capture", file: file, line: line)
    }

    private var originalDocument: String { "С чистого листа\n" + expectedBodyText }

    private func enterText(_ text: String) {
#if os(macOS)
        pasteText(text)
#else
        dismissKeyboardIntroduction()
        app.typeText(text)
#endif
    }

#if os(iOS)
    private func dailyPoint(_ feed: XCUIElement, _ element: XCUIElement? = nil) -> XCUICoordinate {
        let viewport = feed.frame.intersection(app.frame)
        let target = element.map { $0.frame.intersection(viewport) } ?? viewport
        XCTAssertGreaterThanOrEqual(target.width, 24)
        XCTAssertGreaterThanOrEqual(target.height, 24)
        return app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: target.midX - app.frame.minX,
                                 dy: target.midY - app.frame.minY))
    }

    private func waitForDailyRest(_ element: XCUIElement) {
        var previousY = element.frame.minY
        var stableSince = Date()
        let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let y = element.frame.minY
            if abs(y - previousY) >= 1 {
                previousY = y
                stableSince = Date()
                return false
            }
            return Date().timeIntervalSince(stableSince) >= 0.3
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 8), .completed,
                       "The native daily feed must settle before the next gesture")
    }

    private func revealDaily(_ target: XCUIElement, in feed: XCUIElement) {
        XCTAssertTrue(target.waitForExistence(timeout: 15))
        for _ in 0..<40 {
            let viewport = feed.frame.intersection(app.frame)
            if !target.frame.isEmpty && viewport.insetBy(dx: -1, dy: -1).contains(target.frame) { return }
            let start = dailyPoint(feed)
            let direction: CGFloat = target.frame.midY > viewport.midY ? -32 : 32
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: direction)), withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        XCTFail("The actual daily control must be fully visible inside the native feed")
    }

    private func settleDailyBottom(_ feed: XCUIElement, boundary: XCUIElement, previousDay: String) {
        var stableProbes = 0
        for _ in 0..<30 {
            let before = boundary.frame.minY
            let start = dailyPoint(feed)
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -32)), withVelocity: .slow, thenHoldForDuration: 0.2)
            waitForDailyRest(boundary)
            XCTAssertFalse(control("daily-open-note-\(previousDay)").exists,
                           "Small end-of-feed probes must not append another day")
            let viewport = feed.frame.intersection(app.frame)
            let fullyVisible = !boundary.frame.isEmpty && !viewport.isEmpty && viewport.insetBy(dx: -1, dy: -1).contains(boundary.frame)
            stableProbes = abs(boundary.frame.minY - before) < 2 && fullyVisible ? stableProbes + 1 : 0
            if stableProbes >= 2 { return }
        }
        XCTFail("The feed must reach its true, settled scroll end before testing a day pull")
    }

    private func assertNativeDraftValue(_ identifier: String, equals expected: String, _ description: String,
                                        file: StaticString = #filePath, line: UInt = #line) {
        // Read value and placeholder together. A search of the entire Daily
        // tree could outlast the predicate without sampling the field once.
        let field = app.textFields[identifier]
        var lastValue = "<not sampled>"
        var lastPlaceholder = "<not sampled>"
        let exact = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            // UIKit can finish applying rapid input after XCTest reports idle.
            guard let current = try? field.snapshot(), current.identifier == identifier else { return false }
            let value = current.value
            let placeholder = current.placeholderValue
            lastValue = String(reflecting: value as? String)
            lastPlaceholder = String(reflecting: placeholder)
            if expected.isEmpty {
                guard let text = value as? String else { return value == nil }
                return text.isEmpty || (placeholder != nil && text == placeholder)
            }
            return (value as? String) == expected
        }, object: nil)
        // In 50974348612 the complete value appeared about ten seconds
        // after typeText returned. Never type a second time to compensate.
        let result = XCTWaiter.wait(for: [exact], timeout: 18)
        if result != .completed {
            let fresh = try? field.snapshot()
            let freshValue = fresh.map { String(reflecting: $0.value as? String) } ?? "<missing>"
            let freshPlaceholder = fresh.map { String(reflecting: $0.placeholderValue) } ?? "<missing>"
            let diagnostics = XCTAttachment(string:
                "identifier=\(identifier)\nexpected=\(String(reflecting: expected))\nlast value=\(lastValue)\nlast placeholder=\(lastPlaceholder)\n" +
                "fresh value=\(freshValue)\nfresh placeholder=\(freshPlaceholder)\n\(app.debugDescription)")
            diagnostics.name = "native-draft-value-mismatch-\(identifier)"
            diagnostics.lifetime = .keepAlways
            add(diagnostics)
            capture("native-draft-value-mismatch-\(identifier)")
        }
        XCTAssertEqual(result, .completed,
                       "\(description); last value=\(lastValue), placeholder=\(lastPlaceholder)",
                       file: file, line: line)
    }

    private func dismissKeyboardIntroduction(timeout: TimeInterval = 1) {
        // A fresh Simulator can show QuickPath onboarding instead of keys.
        // It accepts part of XCTest's typeText stream, so dismiss that system
        // sheet before sending any text while keeping exact value assertions.
        let introduction = app.staticTexts.matching(NSPredicate(
            format: "label CONTAINS[c] %@ OR (label CONTAINS[c] %@ AND label CONTAINS[c] %@)",
            "Speed up your typing", "пальцем", "букв"
        )).firstMatch
        guard introduction.waitForExistence(timeout: timeout) else { return }
        let proceed = app.buttons.matching(NSPredicate(
            format: "label == %@ OR label == %@", "Continue", "Продолжить"
        )).firstMatch
        waitForInteraction(proceed)
        proceed.tap()
        func dismissed(within seconds: TimeInterval) -> Bool {
            let gone = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !introduction.exists }, object: nil)
            return XCTWaiter.wait(for: [gone], timeout: seconds) == .completed
        }
        // A fresh system keyboard can highlight Continue on the first tap
        // but keep the same QuickPath prompt over the keys.
        if dismissed(within: 3) { return }
        if introduction.exists && proceed.exists && proceed.isHittable { proceed.tap() }
        XCTAssertTrue(dismissed(within: 7), "QuickPath must close before typing")
    }
#endif

    private func openCreatedNote() {
        if !documentField().exists {
#if os(macOS)
            let note = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label == %@", "note-", "С чистого листа")).firstMatch
#else
            let note = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "С чистого листа")).firstMatch
#endif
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
        noteAction("note-history")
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

    private func reviewTrashRestore() {
        noteAction("delete-note")
        let confirm = control("confirm-delete-note")
        let cancel = control("cancel-delete-note")
        waitForInteraction(confirm)
        waitForInteraction(cancel)
        capture("note-delete-confirm-dark")
        cancel.tap()
        assertBodyEquals(originalDocument)

        noteAction("delete-note")
        waitForInteraction(confirm)
        confirm.tap()
        waitForInteraction(control("nav-notes"))
        XCTAssertFalse(control("undo-delete").exists)
#if os(macOS)
        waitForInteraction(control("nav-profile"))
        control("nav-profile").tap()
#else
        let search = control("nav-search")
        waitForInteraction(search)
        search.press(forDuration: 0.9)
#endif
        waitForInteraction(control("theme-toggle"))
        let trash = control("trash")
        XCTAssertTrue(trash.waitForExistence(timeout: 10))
        // Reminders and delivery details can put the trash below the fold.
        let profile = app.scrollViews.containing(.button, identifier: "trash").firstMatch
        for _ in 0..<4 {
            if trash.isHittable { break }
#if os(macOS)
            profile.scroll(byDeltaX: 0, deltaY: -180)
#else
            profile.swipeUp(velocity: .slow)
#endif
        }
        waitForInteraction(trash)
        trash.tap()
        let restore = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label == %@",
                                                       "restore-trash-", "Восстановить С чистого листа")).firstMatch
        waitForInteraction(restore)
        capture("note-trash-dark")
        restore.tap()
        waitForInteraction(control("nav-notes"))
        control("nav-notes").tap()
        waitForInteraction(app.buttons["create-note"])
        openCreatedNote()
        capture("note-restored-from-trash-dark")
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
            noteAction("note-history")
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
        reviewTrashRestore()
        let longDocument = "С чистого листа — очень длинная первая строка заметки, которая занимает несколько строк и прокручивается вместе со всем документом\n" + expectedBodyText + "\nПродолжаем писать с открытой клавиатурой."
        replaceDocument(longDocument, previous: originalDocument)
        capture("long-first-block-keyboard-dark")
        app.terminate()
        launch(dark: true, reset: true)
        capture("notes-empty-dark")
    }

    private func waitForCalendar(_ expanded: Bool) {
        if expanded {
            // The current-month grid starts on Monday and always contains six
            // weeks. Its last real date button proves the full grid is exposed.
            let calendar = Calendar(identifier: .gregorian)
            let first = calendar.date(from: calendar.dateComponents([.year, .month], from: Date()))!
            let mondayOffset = (calendar.component(.weekday, from: first) + 5) % 7
            let last = calendar.date(byAdding: .day, value: 41 - mondayOffset, to: first)!
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.calendar = calendar
            formatter.dateFormat = "yyyy-MM-dd"
            waitForInteraction(app.buttons["date-\(formatter.string(from: last))"])
        } else {
            let nextMonth = app.buttons["next-month"]
            let collapsed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                !nextMonth.exists || !nextMonth.isHittable
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [collapsed], timeout: 15), .completed)
        }
    }

    private func dailyDates() -> (day: String, previousDay: String, neighboringDay: String) {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.dateFormat = "yyyy-MM-dd"
        let now = Date()
        let day = formatter.string(from: now)
        let previousDay = formatter.string(from: Calendar.current.date(byAdding: .day, value: -1, to: now)!)
        let neighboringOffset = Calendar.current.component(.weekday, from: now) == 2 ? 1 : -1
        let neighboringDay = formatter.string(from: Calendar.current.date(byAdding: .day, value: neighboringOffset, to: now)!)
        return (day, previousDay, neighboringDay)
    }

    private func reviewDailyCalendarIntro() {
        capture("daily-empty-light")
        app.buttons["calendar-toggle"].tap()
        waitForCalendar(true)
        waitForInteraction(app.buttons["next-month"])
        capture("daily-month-expanded-light")
        app.buttons["calendar-toggle"].tap()
        waitForCalendar(false)
    }

    private func reviewDailyEditing(day: String) -> [String] {
        let taskText = "Собрать идеи для интерфейса"
#if os(iOS)
        let bodyText = (1...8).map { "Строка \($0) заметки дня" }.joined(separator: "\n") + "\nСегодня довести одну хорошую идею до конца."
#else
        let bodyText = "Сегодня довести одну хорошую идею до конца."
#endif
        app.buttons["add-task-\(day)"].tap()
#if os(macOS)
        let taskField = control("daily-task-input")
        waitForInteraction(taskField)
        taskField.tap()
        enterText(taskText)
#else
        // The task input autofocuses. Tapping it again opens UIKit's Autofill
        // edit menu, which can consume the beginning of a rapid input stream.
        let taskField = app.textFields["daily-task-input"]
        waitForInteraction(taskField)
        dismissKeyboardIntroduction(timeout: 8)
        capture("daily-task-input-ready-light")
        taskField.typeText(taskText)
        // On a fresh Simulator the tip may arrive during the first input.
        dismissKeyboardIntroduction()
        assertNativeDraftValue("daily-task-input", equals: taskText,
                               "Rapid typing must preserve the exact task text before saving")
        capture("daily-task-input-typed-light")
        taskField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: taskText.count))
        assertNativeDraftValue("daily-task-input", equals: "", "Deleting a native draft must clear it")
        capture("daily-task-input-first-cleared-light")
        let emojiDraft = "🧩 Идея для интерфейса"
        taskField.typeText(emojiDraft)
        assertNativeDraftValue("daily-task-input", equals: emojiDraft,
                               "Rapid native input must preserve emoji and Cyrillic together")
        capture("daily-task-input-emoji-light")
        taskField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: emojiDraft.count))
        assertNativeDraftValue("daily-task-input", equals: "", "Deleting an emoji draft must clear it")
        capture("daily-task-input-cleared-light")
        taskField.typeText(taskText)
        assertNativeDraftValue("daily-task-input", equals: taskText,
                               "The exact task draft must be restored before saving")
#endif
        app.buttons["save-daily-task"].tap()
        let task = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", taskText)).firstMatch
        XCTAssertTrue(task.waitForExistence(timeout: 15))
        // The compact Daily header shows quick actions in place of a count.
        // RN exposes the checkbox role in the iOS value, and a button on Mac.
#if os(iOS)
        let taskValuePrefix = "checkbox, "
#else
        let taskValuePrefix = ""
#endif
        XCTAssertEqual(task.value as? String, taskValuePrefix + "unchecked")
        waitForInteraction(task)
        task.tap()
        let checked = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", taskValuePrefix + "checked"), object: task)
        XCTAssertEqual(XCTWaiter.wait(for: [checked], timeout: 10), .completed,
                       "Tapping the task must mark the actual daily task complete")
        capture("daily-task-checked-light")
        let body = documentField()
        waitForInteraction(body)
#if os(iOS)
        let dailyFeed = control("daily-scroll")
        let bodyVisible = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let visible = body.frame.intersection(dailyFeed.frame).intersection(self.app.frame)
            return visible.width >= 44 && visible.height >= 24
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [bodyVisible], timeout: 10), .completed,
                       "The daily body must be visible before focusing its editor")
        let bodyTarget = body.frame.intersection(dailyFeed.frame).intersection(app.frame)
        app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: bodyTarget.midX - app.frame.minX,
                                 dy: bodyTarget.midY - app.frame.minY)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        let bodyAboveKeyboard = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let visible = body.frame.intersection(dailyFeed.frame).intersection(self.app.frame)
            return visible.width >= 44 && visible.height >= 24
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [bodyAboveKeyboard], timeout: 10), .completed,
                       "The focused daily body must remain visible above the keyboard")
#else
        body.tap()
#endif
        enterText("/")
        let paragraph = command("Текст")
        waitForInteraction(paragraph)
#if os(iOS)
        let commandVisible = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let visible = paragraph.frame.intersection(dailyFeed.frame).intersection(self.app.frame)
            return !visible.isEmpty && visible.insetBy(dx: -1, dy: -1).contains(paragraph.frame)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [commandVisible], timeout: 10), .completed,
                       "The Text command must be fully visible inside the native daily feed")
#endif
        capture("daily-body-menu-keyboard-light")
        paragraph.tap()
#if os(iOS)
        let menuClosed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            !self.command("Команды блока").exists
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [menuClosed], timeout: 10), .completed)
        assertBodyEquals("")
#endif
        enterText(bodyText)
        assertBodyEquals(bodyText)
#if os(iOS)
        capture("daily-body-caret-keyboard-light")
#endif
        #if os(macOS)
        // The desktop input stays above the feed while editing the day.
        let focusComposer = control("daily-composer")
        #else
        let focusComposer = control("focus-composer")
        #endif
        waitForInteraction(focusComposer)
        focusComposer.tap()
        let composer = app.descendants(matching: .any).matching(identifier: "daily-composer").firstMatch
        waitForInteraction(composer)
        XCTAssertFalse(app.buttons["send-capture"].exists)
#if os(macOS)
        let multiline = (1...8).map { "Строка \($0) длинной быстрой заметки" }.joined(separator: "\n")
        // The composer is outside the daily feed. This enclosing NSScrollView
        // measures its clipped viewport, not the NSTextView's document extent.
        let composerViewport = app.scrollViews.containing(.textView, identifier: "daily-composer").firstMatch
        XCTAssertTrue(composerViewport.waitForExistence(timeout: 10))
        let initialHeight = composerViewport.frame.height
        enterText(multiline)
        let exactText = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            (composer.value as? String) == multiline
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [exactText], timeout: 10), .completed,
                       "The native composer must preserve all eight lines exactly")
        // Eight 22 pt lines and the text insets exceed the desktop cap.
        // Check the final viewport, including the lower bound, after layout.
        let expanded = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let height = composerViewport.frame.height
            return height > initialHeight + 20 && abs(height - 180) <= 2
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [expanded], timeout: 10), .completed,
                       "Expected a 180 pt desktop draft viewport, got \(composerViewport.frame.height) pt")
        capture("daily-composer-multiline-light")
        app.typeKey("a", modifierFlags: .command)
        app.typeKey(XCUIKeyboardKey.delete.rawValue, modifierFlags: [])
        let cleared = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            (composer.value as? String) == ""
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [cleared], timeout: 10), .completed,
                       "Clearing a multiline draft must empty the native composer")
        let shrunk = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            composerViewport.frame.height <= initialHeight + 1
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [shrunk], timeout: 10), .completed,
                       "Clearing a multiline draft must shrink the native composer viewport")
        capture("daily-composer-cleared-light")
#endif
        let thought = "Быстрая мысль для дневной заметки"
#if os(macOS)
        enterText(thought)
#else
        dismissKeyboardIntroduction()
        composer.typeText(thought)
#endif
        waitForInteraction(app.buttons["send-capture"])
        capture("daily-composer-keyboard-light")
        app.buttons["send-capture"].tap()
        let sentDraftCleared = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard composer.exists else { return false }
            return composer.value == nil || (composer.value as? String) == ""
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [sentDraftCleared], timeout: 10), .completed,
                       "Sending a quick capture must keep the native composer visible and clear its text")
#if os(macOS)
        let capturedThought = app.buttons.matching(NSPredicate(format: "label == %@", thought)).firstMatch
#else
        let capturedThought = app.buttons.matching(NSPredicate(format: "label == %@", thought)).firstMatch
#endif
        XCTAssertTrue(capturedThought.waitForExistence(timeout: 15))
#if os(iOS)
        revealDaily(capturedThought, in: dailyFeed)
        capture("daily-sent-capture-light")
#endif
        control("nav-daily").tap()
#if os(iOS)
        revealDaily(app.buttons["daily-open-note-\(day)"], in: dailyFeed)
#endif
        capture("daily-populated-light")
        app.buttons["daily-open-note-\(day)"].tap()
        assertBodyContains([taskText, bodyText, thought])
        let locallySaved = app.descendants(matching: .any).matching(identifier: "save-status")
            .matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "Сохранено", "Сохранено")).firstMatch
        XCTAssertTrue(locallySaved.waitForExistence(timeout: 15))
        returnToPage("daily")
        app.terminate()
        launch(dark: true, notes: false)
        XCTAssertTrue(capturedThought.waitForExistence(timeout: 15))
#if os(iOS)
        revealDaily(capturedThought, in: dailyFeed)
        capture("daily-restored-capture-dark")
        revealDaily(app.buttons["daily-open-note-\(day)"], in: dailyFeed)
#endif
        XCTAssertTrue(task.waitForExistence(timeout: 15))
        XCTAssertEqual(task.value as? String, taskValuePrefix + "checked",
                       "The completion state must survive the dark relaunch")
        assertBodyEquals(bodyText)
        capture("daily-populated-dark")
        return [taskText, bodyText, thought]
    }

    private func reviewDailyNavigation(day: String, previousDay: String, expected: [String], fullNoteCapture: String) {
        let boundary = app.buttons["previous-day"]
#if os(macOS)
        // ScrollView's testID is not exposed by the macOS Fabric host. Select
        // its real native scroll container through a known descendant.
        let feed = app.scrollViews.containing(.button, identifier: "daily-open-note-\(day)").firstMatch
        XCTAssertTrue(feed.waitForExistence(timeout: 10))
#else
        let feed = control("daily-scroll")
        XCTAssertTrue(feed.waitForExistence(timeout: 10))
        XCTAssertTrue(boundary.waitForExistence(timeout: 10))
#endif
#if os(macOS)
        let window = app.windows.firstMatch
        XCTAssertTrue(window.waitForExistence(timeout: 10))
        let windowFrame = window.frame
        XCTAssertTrue(!windowFrame.isEmpty &&
                      [windowFrame.minX, windowFrame.minY, windowFrame.width, windowFrame.height].allSatisfy { $0.isFinite },
                      "The Mac pull must use a finite, visible window frame")
        for _ in 0..<5 {
            if boundary.exists && boundary.isHittable {
                let visible = boundary.frame.intersection(feed.frame).intersection(windowFrame)
                if visible.width >= 44 && visible.height >= 44 { break }
            }
            feed.scroll(byDeltaX: 0, deltaY: -180)
        }
#else
        settleDailyBottom(feed, boundary: boundary, previousDay: previousDay)
#endif
        waitForInteraction(boundary)
        XCTAssertFalse(control("daily-open-note-\(previousDay)").exists)
#if os(macOS)
        let visibleTarget = boundary.frame.intersection(feed.frame).intersection(windowFrame)
        XCTAssertGreaterThanOrEqual(visibleTarget.width, 44)
        XCTAssertGreaterThanOrEqual(visibleTarget.height, 44,
                                    "The day-pull target must be visible above the composer before dragging")
        let pull = window.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(
            dx: visibleTarget.midX - windowFrame.minX, dy: visibleTarget.midY - windowFrame.minY))
#else
        let visibleTarget = boundary.frame.intersection(feed.frame).intersection(app.frame)
        XCTAssertGreaterThanOrEqual(visibleTarget.width, 44)
        XCTAssertGreaterThanOrEqual(visibleTarget.height, 44,
                                    "The day-pull target must be visible above the composer before dragging")
        let baselineY = boundary.frame.minY
        let shortPull = dailyPoint(feed, boundary)
        shortPull.press(forDuration: 0.1, thenDragTo: shortPull.withOffset(CGVector(dx: 0, dy: -32)), withVelocity: .slow, thenHoldForDuration: 0.2)
        waitForDailyRest(boundary)
        XCTAssertFalse(control("daily-open-note-\(previousDay)").exists,
                       "A short pull must not append yesterday")
        let returned = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            abs(boundary.frame.minY - baselineY) < 2
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [returned], timeout: 10), .completed,
                       "The short pull must settle before testing the committed gesture")
        let pull = dailyPoint(feed, boundary)
#endif
        pull.press(forDuration: 0.1, thenDragTo: pull.withOffset(CGVector(dx: 0, dy: -145)), withVelocity: .slow, thenHoldForDuration: 0.7)
        XCTAssertTrue(control("daily-open-note-\(previousDay)").waitForExistence(timeout: 15), "The committed pull must append yesterday's actual daily note")
        capture("daily-boundary-pull-ended-dark")
        app.buttons["calendar-today"].tap()
        waitForInteraction(app.buttons["calendar-toggle"])
        app.buttons["calendar-toggle"].tap()
        waitForCalendar(true)
        waitForInteraction(app.buttons["next-month"])
        capture("daily-month-expanded-dark")
        app.buttons["next-month"].tap()
#if os(macOS)
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        let calendar = Calendar(identifier: .gregorian)
        formatter.calendar = calendar
        formatter.dateFormat = "yyyy-MM-dd"
        var middle = calendar.dateComponents([.year, .month], from: formatter.date(from: day)!)
        middle.day = 15
        let currentMonthMiddle = calendar.date(from: middle)!
        let nextMonthMiddle = calendar.date(byAdding: .month, value: 1, to: currentMonthMiddle)!
        waitForInteraction(app.buttons["date-\(formatter.string(from: nextMonthMiddle))"])
#endif
        capture("daily-next-month-dark")
        app.buttons["previous-month"].tap()
#if os(macOS)
        waitForInteraction(app.buttons["date-\(formatter.string(from: currentMonthMiddle))"])
#endif
        waitForInteraction(app.buttons["date-\(day)"])
        app.buttons["date-\(day)"].tap()
        waitForInteraction(app.buttons["daily-open-note-\(day)"])
        app.buttons["daily-open-note-\(day)"].tap()
        if expected.isEmpty {
            assertBodyEquals("")
        } else {
            assertBodyContains(expected)
        }
#if os(macOS)
        waitForInteraction(control("note-attach"))
#else
        waitForInteraction(command("Добавить блок"))
#endif
        capture(fullNoteCapture)
        returnToPage("daily")
#if os(macOS)
        // Desktop settings are a persistent sidebar destination.
        waitForInteraction(control("nav-profile"))
        capture("profile-sidebar-dark")
#else
        let navigation = control("nav-search")
        waitForInteraction(navigation)
        let start = navigation.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5))
        start.press(forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: 150, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.7)
        waitForInteraction(control("nav-profile"))
        capture("profile-pull-revealed-dark")
#endif
        control("nav-profile").tap()
        let themeToggle = control("theme-toggle")
        waitForInteraction(themeToggle)
        capture("profile-settings-dark")
#if os(macOS)
        XCTAssertFalse(control("agentic-search-open").exists, "Safari search settings are available only in the iOS app")
#else
        // Review the actual shared settings UI in the existing profile pass.
        // The provider is restored before continuing the other app scenarios.
        let searchSettings = control("agentic-search-open")
        waitForInteraction(searchSettings)
        searchSettings.tap()
        waitForInteraction(control("agentic-search-provider-claude"))
        capture("agentic-search-dark")
        control("agentic-search-provider-claude").tap()
        waitForInteraction(control("agentic-search-back"))
        swipeFromLeftEdge()
        let selectedClaude = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            searchSettings.exists && searchSettings.label.contains("Claude")
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [selectedClaude], timeout: 5), .completed)
#endif
        themeToggle.tap()
#if os(macOS)
        waitForLightAppearance(themeToggle)
        waitForLightNavigationInk()
#endif
        capture("profile-settings-light")
#if !os(macOS)
        searchSettings.tap()
        waitForInteraction(control("agentic-search-provider-system"))
        control("agentic-search-provider-system").tap()
        control("agentic-search-back").tap()
        let restoredSystem = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            searchSettings.exists && searchSettings.label.contains("Как в Safari")
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [restoredSystem], timeout: 5), .completed)
        searchSettings.tap()
        waitForInteraction(control("agentic-search-provider-system"))
        capture("agentic-search-light")
        control("agentic-search-back").tap()
#endif
    }

    func testDailyInboxCalendarAndHiddenProfile() {
        launch(reset: true, notes: false)
        reviewDailyCalendarIntro()
        // Keep calendar/day/profile coverage independent of native text entry.
        app.terminate()
        launch(dark: true, notes: false)
        // The second launch can be on the next day after the light-mode pass.
        let dates = dailyDates()
        reviewDailyNavigation(day: dates.day, previousDay: dates.previousDay, expected: [], fullNoteCapture: "daily-calendar-note-toolbar-dark")
    }

    func testDailyInboxEditingAndPersistence() {
        launch(reset: true, notes: false)
        let dates = dailyDates()
        let expected = reviewDailyEditing(day: dates.day)
        // Stay in the displayed Monday–Sunday week while checking that each
        // date keeps its own note and the original content survives a return.
#if os(macOS)
        app.buttons["calendar-toggle"].tap()
#endif
        waitForInteraction(app.buttons["date-\(dates.neighboringDay)"])
        app.buttons["date-\(dates.neighboringDay)"].tap()
        waitForInteraction(app.buttons["daily-open-note-\(dates.neighboringDay)"])
#if os(macOS)
        // Selecting a date closes the desktop calendar popover.
        app.buttons["calendar-toggle"].tap()
#endif
        waitForInteraction(app.buttons["date-\(dates.day)"])
        app.buttons["date-\(dates.day)"].tap()
        waitForInteraction(app.buttons["daily-open-note-\(dates.day)"])
        app.buttons["daily-open-note-\(dates.day)"].tap()
        assertBodyContains(expected)
#if os(macOS)
        waitForInteraction(control("note-attach"))
#else
        waitForInteraction(command("Добавить блок"))
#endif
        capture("daily-full-note-toolbar-dark")
    }

#if os(iOS)
    private func swipeFromLeftEdge() {
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.006, dy: 0.38))
        let destination = app.coordinate(withNormalizedOffset: CGVector(dx: 0.76, dy: 0.38))
        edge.press(forDuration: 0.05, thenDragTo: destination, withVelocity: .slow, thenHoldForDuration: 0.2)
    }
#endif

    func testNotesTreeAndFavorites() {
        let parentTitle = "Проект нового интерфейса"
        let childTitle = "Идеи и исследования"
        launch(reset: true)
        app.buttons["create-note"].tap()
        let body = documentField()
        waitForInteraction(body)
        body.tap()
        enterText(parentTitle)
        assertBodyEquals(parentTitle)
        noteAction("favorite-note")
        noteAction("add-child")
        waitForInteraction(body)
        body.tap()
        enterText(childTitle)
        assertBodyEquals(childTitle)
        let locallySaved = app.descendants(matching: .any).matching(identifier: "save-status")
            .matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "Сохранено", "Сохранено")).firstMatch
        XCTAssertTrue(locallySaved.waitForExistence(timeout: 15))
#if os(iOS)
        // The child's edge return must reveal its originating note before
        // the ordinary Back button can return to the tree.
        swipeFromLeftEdge()
        assertBodyEquals(parentTitle)
#endif
        returnToPage("notes")
        // Select tree rows explicitly. The compact library has no duplicate
        // Recent section until the sixth document. Desktop tabs and results
        // can also carry exactly these titles.
        let parents = app.buttons.matching(NSPredicate(
            format: "(identifier BEGINSWITH %@ OR identifier BEGINSWITH %@) AND label == %@",
            "note-", "desktop-favorite-", parentTitle))
        let children = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH %@ AND label == %@", "note-", childTitle))
        XCTAssertTrue(parents.firstMatch.waitForExistence(timeout: 15))
        XCTAssertEqual(parents.count, 2, "Parent appears in Favorites and the tree")
        XCTAssertEqual(children.count, 1, "Child appears beneath its parent in the tree")
        capture("notes-tree-favorite-light")
        app.terminate()
        launch(dark: true)
        XCTAssertTrue(parents.firstMatch.waitForExistence(timeout: 15))
        XCTAssertEqual(parents.count, 2)
        XCTAssertEqual(children.count, 1)
        capture("notes-tree-favorite-dark")
        let collapse = app.buttons["Свернуть " + parentTitle]
        waitForInteraction(collapse)
        collapse.tap()
        let collapsed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            children.count == 0
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [collapsed], timeout: 10), .completed)
        app.buttons["Развернуть " + parentTitle].tap()
        let expanded = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            children.count == 1
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [expanded], timeout: 10), .completed)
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
        func visibleMenu() -> CGRect {
#if os(macOS)
            // XCUIApplication has no AXFrame on macOS. Its main window does.
            return menu.frame.intersection(app.webViews.firstMatch.frame).intersection(app.windows.firstMatch.frame)
#else
            return menu.frame.intersection(app.webViews.firstMatch.frame).intersection(app.frame)
#endif
        }
        func fullyVisible() -> Bool {
            guard target.exists && target.isHittable && menu.exists else { return false }
            let viewport = visibleMenu()
            let row = target.frame
            return !viewport.isNull && !row.isEmpty && viewport.contains(row)
        }
        for _ in 0..<8 {
            if fullyVisible() { return target }
            let viewport = visibleMenu()
            guard !viewport.isNull && !viewport.isEmpty else {
                XCTFail("The command menu must have a visible scroll viewport")
                return target
            }
            let scrollDown = !target.exists || target.frame.midY >= viewport.midY
#if os(macOS)
            // Element-based wheel events are safe only while the entire menu
            // is inside the app's WebView; do not aim at a clipped center.
            guard viewport.contains(menu.frame) else {
                XCTFail("The Mac command menu must be fully inside its WebView before scrolling")
                return target
            }
            menu.scroll(byDeltaX: 0, deltaY: scrollDown ? -60 : 60)
#else
            let origin = app.coordinate(withNormalizedOffset: .zero)
            func point(_ fraction: CGFloat) -> XCUICoordinate {
                origin.withOffset(CGVector(dx: viewport.midX - app.frame.minX,
                                           dy: viewport.minY + viewport.height * fraction - app.frame.minY))
            }
            let start = point(scrollDown ? 0.75 : 0.35)
            let end = point(scrollDown ? 0.35 : 0.75)
            start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.2)
#endif
        }
        waitForInteraction(target)
        XCTAssertTrue(fullyVisible(), "The whole command row must be inside the visible menu before tapping")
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
            let menuClosed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                !self.command("Команды блока").exists
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [menuClosed], timeout: 10), .completed)
            assertBodyEquals("Документ из блоков\nПланы\nСобрать идеи\nСтрока с отступом")
            capture("blocks-\(theme)")
            app.terminate()
        }
    }
}
