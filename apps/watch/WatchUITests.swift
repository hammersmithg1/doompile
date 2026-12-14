import XCTest
import CryptoKit

final class WatchUITests: XCTestCase {
    private var permissionMonitor: NSObjectProtocol?
    override func setUpWithError() throws {
        continueAfterFailure = false; executionTimeAllowance = 90
        let environment = ProcessInfo.processInfo.environment
        let ownedDevice = environment["DOOMPILE_WATCH_REVIEW_OWNED_DEVICE"] ?? ""
        XCTAssertNotNil(UUID(uuidString: ownedDevice), "Only the host's newly-created Simulator may run normal-storage cases.")
        XCTAssertEqual(environment["SIMULATOR_UDID"]?.lowercased(), ownedDevice.lowercased())
        permissionMonitor = addUIInterruptionMonitor(withDescription: "Microphone permission") { alert in
            for name in ["Разрешить", "Allow", "OK", "ОК"] {
                let button = alert.buttons[name]
                if button.exists { button.tap(); return true }
            }
            return false
        }
    }
    override func tearDownWithError() throws {
        if let permissionMonitor { removeUIInterruptionMonitor(permissionMonitor) }
    }
    private func application(scope: String = UUID().uuidString) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--doompile-watch-review"]
        app.launchEnvironment["DOOMPILE_WATCH_REVIEW_KEY"] = scope
        return app
    }
    private func cleanup(_ app: XCUIApplication) {
        app.terminate(); app.launchArguments.append("--doompile-watch-cleanup"); app.launch(); app.terminate()
    }
    private func capture(_ name: String, app: XCUIApplication) {
        let image = XCTAttachment(screenshot: app.screenshot()); image.name = name; image.lifetime = .keepAlways; add(image)
    }
    @MainActor private func captureSystem(_ phase: String, system: XCUIApplication, app: XCUIApplication, includeAX: Bool = true) {
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = "watch-widget-discovery-" + phase; image.lifetime = .keepAlways; add(image)
        let running = system.state != .notRunning
        let frame = running ? String(describing: system.frame) : "unavailable"
        let tree = running && includeAX ? system.debugDescription : "Full AX omitted for this settled image/state capture."
        let ax = XCTAttachment(string: "Actual system UI evidence; a stage capture alone is not widget launch proof. phase=\(phase), system=\(ProcessInfo.processInfo.environment["DOOMPILE_WATCH_SYSTEM_BUNDLE"] ?? ""), systemState=\(system.state.rawValue), appState=\(app.state.rawValue), systemFrame=\(frame)\n" + tree)
        ax.name = "watch-widget-discovery-ax-" + phase; ax.lifetime = .keepAlways; add(ax)
    }
    @MainActor private func systemControl(_ system: XCUIApplication, labels: [String], timeout: TimeInterval = 1.5) -> XCUIElement? {
        let deadline = Date().addingTimeInterval(timeout)
        let predicate = NSPredicate(format: "label IN %@ OR identifier IN %@ OR value IN %@", labels, labels, labels)
        repeat {
            for query in [system.buttons, system.cells, system.staticTexts, system.otherElements] {
                let controls = query.matching(predicate).allElementsBoundByIndex.filter { $0.exists && $0.isHittable && $0.isEnabled }
                if controls.count > 1 { return nil }
                if controls.count == 1 { return controls[0] }
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.15))
        } while Date() < deadline
        return nil
    }
    @MainActor private func tapSystemControl(_ element: XCUIElement) {
        let proof = XCTAttachment(string: "Actual native control: label=\(element.label), identifier=\(element.identifier), frame=\(element.frame)")
        proof.name = "watch-widget-native-control"; proof.lifetime = .keepAlways; add(proof)
        element.tap()
    }
    private struct OCRWord {
        let text: String
        let confidence: Double
        let box: CGRect
        var fullyVisible: Bool {
            box.minX > 0 && box.minY > 0 && box.maxX < 1 && box.maxY < 1
        }
    }
    private struct OCRFrame {
        let id: String
        let hash: String
        let time: Date
        let stage: String
        let viewport: CGRect
        let words: [OCRWord]
        let languages: [String]
    }
    private func normalized(_ text: String) -> String { text.lowercased().split(whereSeparator: { $0.isWhitespace }).joined(separator: " ") }
    private func ocrFailure(_ message: String) -> NSError { NSError(domain: "WatchOCR", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
    @MainActor private func ocrFrame(_ stage: String, system: XCUIApplication, app: XCUIApplication) throws -> OCRFrame {
        let persistedApp = stage == "persisted-app"
        if persistedApp {
            XCTAssertEqual(app.state, .runningForeground)
        } else {
            XCTAssertEqual(app.state, .notRunning); XCTAssertEqual(system.state, .runningForeground)
        }
        let viewport = persistedApp ? app.frame : system.frame
        XCTAssertEqual(viewport.minX, 0, accuracy: 0.5); XCTAssertEqual(viewport.minY, 0, accuracy: 0.5)
        XCTAssertEqual(viewport.width, 211, accuracy: 0.5); XCTAssertEqual(viewport.height, 257, accuracy: 0.5)
        guard let nonce = ProcessInfo.processInfo.environment["DOOMPILE_WATCH_OCR_NONCE"], UUID(uuidString: nonce) != nil else { throw ocrFailure("Missing host OCR nonce") }
        let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("DoompileWatchOCR", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let id = UUID().uuidString.lowercased()
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let captured = Date()
        let hash = SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()
        let name = "frame-" + id + ".png"
        try png.write(to: folder.appendingPathComponent(name), options: .atomic)
        let request: [String: Any] = ["schema": 1, "nonce": nonce, "requestID": id, "stage": stage,
            "imageName": name, "imageSHA256": hash, "capturedAt": captured.timeIntervalSince1970,
            "pointFrame": ["x": viewport.minX, "y": viewport.minY, "width": viewport.width, "height": viewport.height]]
        try JSONSerialization.data(withJSONObject: request).write(to: folder.appendingPathComponent("request-" + id + ".json"), options: .atomic)
        let response = folder.appendingPathComponent("response-" + id + ".json")
        let deadline = Date().addingTimeInterval(7)
        while Date() < deadline {
            if FileManager.default.fileExists(atPath: response.path) {
                guard let envelope = try JSONSerialization.jsonObject(with: Data(contentsOf: response)) as? [String: Any],
                      envelope["schema"] as? Int == 1, envelope["nonce"] as? String == nonce,
                      envelope["requestID"] as? String == id, envelope["stage"] as? String == stage else { throw ocrFailure("Foreign/stale OCR response") }
                guard envelope["ok"] as? Bool == true, let result = envelope["result"] as? [String: Any] else { throw ocrFailure(envelope["error"] as? String ?? "Host OCR failed") }
                guard result["coordinateSystem"] as? String == "normalized-bottom-left",
                      let image = result["image"] as? [String: Any], image["sha256"] as? String == hash,
                      image["pixelWidth"] as? Int == 422, image["pixelHeight"] as? Int == 514,
                      image["bytes"] as? Int == png.count, image["orientation"] as? String == "up",
                      let observations = result["observations"] as? [[String: Any]], observations.count <= 256 else { throw ocrFailure("OCR image identity/dimensions mismatch") }
                var words: [OCRWord] = []
                for item in observations {
                    guard let text = item["text"] as? String, let confidence = item["confidence"] as? Double,
                          let box = item["normalizedBox"] as? [String: Double],
                          let x = box["x"], let y = box["y"], let w = box["width"], let h = box["height"],
                          [x,y,w,h,confidence].allSatisfy({ $0.isFinite }), x >= 0, y >= 0, w > 0, h > 0,
                          x+w <= 1.000001, y+h <= 1.000001, confidence >= 0, confidence <= 1 else { throw ocrFailure("Invalid actual OCR observation") }
                    words.append(OCRWord(text: text, confidence: confidence, box: CGRect(x: x, y: y, width: w, height: h)))
                }
                return OCRFrame(id: id, hash: hash, time: captured, stage: stage, viewport: viewport,
                                words: words, languages: result["recognitionLanguages"] as? [String] ?? [])
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        throw ocrFailure("Bounded actual OCR response timed out")
    }
    private func ocrMatch(_ frame: OCRFrame, labels: [String]) throws -> OCRWord? {
        let allowed = Set(labels.map { normalized($0) })
        let values = frame.words.filter { $0.confidence >= 0.75 && allowed.contains(normalized($0.text)) }
        guard values.count <= 1 else { throw ocrFailure("Ambiguous exact OCR target in actual frame") }
        // Check both frames of every tap. Clipped labels still count as duplicate
        // or forbidden text, but cannot supply a tap coordinate.
        return values.first.flatMap { $0.fullyVisible ? $0 : nil }
    }
    private func point(_ word: OCRWord, frame: OCRFrame) -> CGPoint {
        CGPoint(x: frame.viewport.minX + word.box.midX * frame.viewport.width,
                y: frame.viewport.minY + (1-word.box.midY) * frame.viewport.height)
    }
    private func hasOCR(_ frame: OCRFrame, labels: [String]) -> Bool {
        frame.words.contains { word in word.confidence >= 0.75 && labels.contains { normalized($0) == normalized(word.text) } }
    }
    @MainActor private func tapOCR(_ frame: OCRFrame, labels: [String], system: XCUIApplication, app: XCUIApplication) throws {
        var candidate = frame
        for _ in 0..<3 {
            guard let first = try ocrMatch(candidate, labels: labels) else { break }
            let fresh = try ocrFrame(candidate.stage, system: system, app: app)
            if let second = try ocrMatch(fresh, labels: labels) {
                let a = point(first, frame: candidate), b = point(second, frame: fresh)
                if normalized(first.text) == normalized(second.text), abs(a.x-b.x) <= 2, abs(a.y-b.y) <= 2,
                   Date().timeIntervalSince(fresh.time) < 5, b.x > 0, b.x < 211, b.y > 40, b.y < 257 {
                    XCTAssertEqual(app.state, .notRunning); XCTAssertEqual(system.state, .runningForeground)
                    let proof = XCTAttachment(string: "ACTUAL OCR text=\(second.text), confidence=\(second.confidence), stage=\(fresh.stage), firstID=\(candidate.id), firstSHA=\(candidate.hash), currentID=\(fresh.id), currentSHA=\(fresh.hash), normalizedBottomLeftBox=\(second.box), actualViewport=\(fresh.viewport), actualPoint=\(b). Fresh real frame agreement <=2pt; host overlays retained.")
                    proof.name = "watch-widget-actual-ocr-tap"; proof.lifetime = .keepAlways; add(proof)
                    system.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: b.x, dy: b.y)).tap()
                    return
                }
            }
            candidate = fresh
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        // Callers may perform a bounded native gallery search, never tap the
        // stale coordinate. Schema/auth/ambiguous-target errors remain fatal.
        throw NSError(domain: "WatchOCRTarget", code: 2,
            userInfo: [NSLocalizedDescriptionKey: "Exact OCR target did not remain stable in bounded fresh frames"])
    }
    @MainActor private func scrollSystemContent(up: Bool, system: XCUIApplication, app: XCUIApplication) {
        XCTAssertEqual(app.state, .notRunning); XCTAssertEqual(system.state, .runningForeground)
        let viewport = system.frame
        XCTAssertEqual(viewport.minX, 0, accuracy: 0.5); XCTAssertEqual(viewport.minY, 0, accuracy: 0.5)
        XCTAssertEqual(viewport.width, 211, accuracy: 0.5); XCTAssertEqual(viewport.height, 257, accuracy: 0.5)
        let origin = system.coordinate(withNormalizedOffset: .zero)
        // A normal window.swipeUp kept flinging beyond the actual Doompile row
        // (run46328808187); a short slow drag holds its endpoint before release.
        origin.withOffset(CGVector(dx: 105.5, dy: up ? 220 : 100)).press(forDuration: 0.05,
            thenDragTo: origin.withOffset(CGVector(dx: 105.5, dy: up ? 100 : 220)),
            withVelocity: .slow, thenHoldForDuration: 0.3)
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))
    }
    @MainActor private func finishOCRWidgetInstallation(system: XCUIApplication, app: XCUIApplication) throws {
        var frame = try ocrFrame("gallery", system: system, app: app)
        guard hasOCR(frame, labels: ["Featured", "Widgets", "All Apps", "All Widgets"]) else { throw ocrFailure("Actual native gallery heading was not recognized") }
        var selected = false
        var previousScrollUp = true
        for _ in 0..<6 {
            if let own = try ocrMatch(frame, labels: ["Doompile"]) {
                if point(own, frame: frame).y < 75 {
                    scrollSystemContent(up: false, system: system, app: app); previousScrollUp = false
                } else {
                    do {
                        try tapOCR(frame, labels: ["Doompile"], system: system, app: app)
                        selected = true; break
                    } catch let error as NSError where error.domain == "WatchOCRTarget" && error.code == 2 {
                        // The actual row moved after our last scroll; reverse
                        // that controlled scroll and reacquire real text.
                        previousScrollUp.toggle()
                        scrollSystemContent(up: previousScrollUp, system: system, app: app)
                    }
                }
            } else {
                // All Apps is an observed list heading, not a proven button.
                scrollSystemContent(up: true, system: system, app: app); previousScrollUp = true
            }
            frame = try ocrFrame("gallery", system: system, app: app)
        }
        guard selected else { throw ocrFailure("Doompile was not found in bounded real gallery scrolls") }
        RunLoop.current.run(until: Date().addingTimeInterval(0.6))
        frame = try ocrFrame("own-gallery", system: system, app: app)
        let addLabels = ["Add Widget", "Add", "Добавить виджет", "Добавить"]
        let recordingLabel = "Записать встречу" // The separate configuration caption is only an anchor.
        for _ in 0..<3 where !hasOCR(frame, labels: ["Your Widgets"]) {
            guard hasOCR(frame, labels: ["Doompile", "Запись встречи", "Записать встречу"]) else { throw ocrFailure("Actual own-widget gallery anchor is missing") }
            // Run46329852402 reached this screen while navigation was still
            // moving and the preview was only grey loading bars. A header is
            // evidence of navigation, never a substitute for a real control.
            for _ in 0..<3 where !hasOCR(frame, labels: addLabels + [recordingLabel, "Your Widgets"]) {
                RunLoop.current.run(until: Date().addingTimeInterval(0.3))
                frame = try ocrFrame("own-gallery", system: system, app: app)
            }
            if hasOCR(frame, labels: ["Your Widgets"]) { break }
            guard hasOCR(frame, labels: addLabels + [recordingLabel]) else {
                captureSystem("own-widget-controls-not-ready", system: system, app: app)
                throw ocrFailure("Actual own-widget controls did not render in bounded OCR waits")
            }
            captureSystem("actual-own-widget-before-add", system: system, app: app, includeAX: false)
            if let add = try addLabels.first(where: { try ocrMatch(frame, labels: [$0]) != nil }) {
                try tapOCR(frame, labels: [add], system: system, app: app)
            } else {
                try tapOCR(frame, labels: [recordingLabel], system: system, app: app)
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.6))
            frame = try ocrFrame("own-gallery", system: system, app: app)
        }
        guard hasOCR(frame, labels: ["Your Widgets"]) else { throw ocrFailure("Actual widget editor did not return after installation") }
        let settled = try ocrFrame("edit-stack", system: system, app: app)
        guard hasOCR(settled, labels: ["Your Widgets"]), Date().timeIntervalSince(settled.time) < 5 else { throw ocrFailure("Fresh installed-widget editor anchor disappeared") }
        captureSystem("actual-ocr-widget-editor", system: system, app: app, includeAX: false)
        // Actual 409A716F native Your Widgets checkmark center, authorized by root.
        XCTAssertEqual(app.state, .notRunning); XCTAssertEqual(system.frame.width, 211, accuracy: 0.5)
        XCTAssertEqual(system.frame.height, 257, accuracy: 0.5)
        system.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 35, dy: 38)).tap()
        var stack = try ocrFrame("installed-stack", system: system, app: app)
        for _ in 0..<3 where !hasOCR(stack, labels: ["Doompile"]) {
            scrollSystemContent(up: true, system: system, app: app)
            stack = try ocrFrame("installed-stack", system: system, app: app)
        }
        guard !hasOCR(stack, labels: ["Featured", "Your Widgets", "Add Widget", "All Apps"]),
              let own = try ocrMatch(stack, labels: ["Doompile"]), point(own, frame: stack).y > 60 else { throw ocrFailure("Actual installed Smart Stack card was not uniquely established") }
        if stack.languages.contains(where: { $0.hasPrefix("ru") }) {
            guard hasOCR(stack, labels: ["Записать встречу"]) else { throw ocrFailure("Actual recording widget text was not recognized") }
        }
        captureSystem("actual-widget-before-cold-tap", system: system, app: app, includeAX: false)
        try tapOCR(stack, labels: ["Doompile"], system: system, app: app)
    }
    private func assertRecording(_ app: XCUIApplication) -> XCUIElement {
        let finish = app.buttons["watch-finish-recording"]
        if finish.waitForExistence(timeout: 3) { return finish }
        let neutralHeader = app.staticTexts["Встреча"].firstMatch
        XCTAssertTrue(neutralHeader.waitForExistence(timeout: 3))
        // XCTest invokes its interruption monitor on an interaction. Give a
        // late system prompt a second opportunity within the original budget.
        // Never tap Start here, including when launched through Smart Stack.
        let deadline = Date().addingTimeInterval(20)
        for _ in 0..<2 {
            neutralHeader.tap()
            if finish.waitForExistence(timeout: 3) { return finish }
        }
        if !finish.waitForExistence(timeout: max(0, deadline.timeIntervalSinceNow)) {
            capture("watch-start-unconfirmed", app: app)
            XCTFail("The real AVAudioRecorder must start; a simulated recording is not accepted.")
        }
        return finish
    }
    private func assertSavedCapture(_ app: XCUIApplication, count: Int = 1) {
        let saved = app.staticTexts["На часах: \(count)"]
        XCTAssertTrue(saved.waitForExistence(timeout: 10))
        let value = saved.value as? String ?? ""
        XCTAssertTrue(value.hasSuffix("готово"), "The finalized AAC file must be readable by AVAudioPlayer.")
        XCTAssertGreaterThanOrEqual(Int(value.split(separator: " ").first ?? "") ?? 0, 2, "The finalized recording must contain the actual captured duration.")
    }
    func testManualRecordAndFinish() throws {
        let app = application()
        defer { cleanup(app) }
        app.launch()
        let start = app.buttons["watch-start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 20)); XCTAssertTrue(start.isHittable)
        XCTAssertTrue(app.staticTexts["Запись сохранится на часах. iPhone может быть не рядом."].exists)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 3))
        let startFrame = start.frame
        XCTAssertTrue(start.isEnabled && start.isHittable && app.frame.contains(startFrame))
        XCTAssertGreaterThanOrEqual(min(startFrame.width, startFrame.height), 44)
        capture("watch-idle", app: app)
        // The cold simulator kept the enabled Start button after a synthetic
        // tap in run 49148472540. Use one deliberate touch in its live frame.
        start.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.16)
        let finish = assertRecording(app)
        let window = app.windows.firstMatch
        let viewport = window.exists ? window.frame : app.frame
        let geometry = XCTAttachment(string: "viewport=\(viewport); finish=\(finish.frame)")
        geometry.name = "watch-finish-geometry"; geometry.lifetime = .keepAlways; add(geometry)
        XCTAssertTrue(viewport.height.isFinite && viewport.height > 0)
        XCTAssertGreaterThanOrEqual(finish.frame.height, 44)
        XCTAssertGreaterThanOrEqual(finish.frame.minY, viewport.minY)
        XCTAssertLessThanOrEqual(finish.frame.maxY, viewport.maxY, "The complete Stop button must stay inside the visible Watch viewport.")
        capture("watch-recording", app: app)
        let hint = app.staticTexts["Можно опустить руку"]
        XCTAssertTrue(hint.exists)
        XCTAssertTrue(viewport.contains(hint.frame))
        XCTAssertLessThanOrEqual(hint.frame.maxY, finish.frame.minY)
        Thread.sleep(forTimeInterval: 2)
        finish.tap()
        XCTAssertTrue(start.waitForExistence(timeout: 15)); assertSavedCapture(app)
        capture("watch-recording-saved", app: app)
        let count = app.staticTexts["На часах: 1"]
        let status = app.staticTexts["watch-queue-status"]
        let retry = app.buttons["watch-retry-transfer"]
        XCTAssertTrue(status.exists && retry.isHittable)
        XCTAssertTrue(viewport.contains(status.frame) && viewport.contains(retry.frame))
        XCTAssertGreaterThanOrEqual(retry.frame.height, 44)
        XCTAssertLessThanOrEqual(start.frame.maxY, count.frame.minY)
        XCTAssertLessThanOrEqual(count.frame.maxY, status.frame.minY)
        XCTAssertLessThanOrEqual(status.frame.maxY, retry.frame.minY)
        app.terminate(); app.launch()
        XCTAssertTrue(start.waitForExistence(timeout: 20)); assertSavedCapture(app)
        capture("watch-recording-persisted", app: app)
    }
    @MainActor func testSmartStackWidgetColdLaunch() throws {
        let app = XCUIApplication()
        app.launchArguments = []; app.launchEnvironment = [:]
        defer { app.terminate() }
        // Apple requires running the containing app before manually adding its
        // widget. This bootstrap never records; the future widget tap must be
        // the action that starts a new, previously terminated process.
        app.launch()
        XCTAssertTrue(app.buttons["watch-start-recording"].waitForExistence(timeout: 20))
        app.terminate()
        XCTAssertEqual(app.state, .notRunning)
        guard let identifier = ProcessInfo.processInfo.environment["DOOMPILE_WATCH_SYSTEM_BUNDLE"], !identifier.isEmpty else {
            XCTFail("No actual inventory-derived Watch shell; no widget proof."); return
        }
        let system = XCUIApplication(bundleIdentifier: identifier)
        XCTAssertNotEqual(system.state, .notRunning, "The actual installed shell must already run; never launch or activate a system helper.")
        let face = system.otherElements["Watch Face"]
        for _ in 0..<2 where !face.exists { XCUIDevice.shared.press(.home) }
        guard face.waitForExistence(timeout: 2), system.state == .runningForeground else {
            captureSystem("missing-watch-face", system: system, app: app)
            XCTFail("Native watch face was not found; no widget proof."); return
        }
        var openedEditor = false
        for attempt in 0..<3 {
            // The prior window.swipeUp was a no-op on the actual Numerals Duo
            // face (run 46326871618). Retry only from that observable face.
            guard face.exists else {
                captureSystem("unexpected-state-before-edge-up", system: system, app: app)
                throw ocrFailure("Smart Stack was not established and the native watch face disappeared")
            }
            XCTAssertEqual(app.state, .notRunning); XCTAssertEqual(system.state, .runningForeground)
            let viewport = system.frame
            XCTAssertEqual(viewport.minX, 0, accuracy: 0.5); XCTAssertEqual(viewport.minY, 0, accuracy: 0.5)
            XCTAssertEqual(viewport.width, 211, accuracy: 0.5); XCTAssertEqual(viewport.height, 257, accuracy: 0.5)
            captureSystem("watch-face-before-edge-up-\(attempt)", system: system, app: app, includeAX: false)
            let origin = system.coordinate(withNormalizedOffset: .zero)
            origin.withOffset(CGVector(dx: 105.5, dy: 249)).press(forDuration: 0.05,
                thenDragTo: origin.withOffset(CGVector(dx: 105.5, dy: 60)))
            RunLoop.current.run(until: Date().addingTimeInterval(0.6))
            if let edit = systemControl(system, labels: ["Edit", "Изменить"], timeout: 0.3) {
                captureSystem("actual-smart-stack-edit", system: system, app: app, includeAX: false)
                tapSystemControl(edit); openedEditor = true; break
            }
            let stack = try ocrFrame("smart-stack", system: system, app: app)
            if try ocrMatch(stack, labels: ["Edit", "Изменить"]) != nil {
                captureSystem("actual-ocr-smart-stack-edit", system: system, app: app, includeAX: false)
                try tapOCR(stack, labels: ["Edit", "Изменить"], system: system, app: app)
                openedEditor = true; break
            }
            guard face.exists else {
                captureSystem("unrecognized-stack-after-edge-up", system: system, app: app)
                throw ocrFailure("The native gesture left the watch face without an actual Edit control")
            }
        }
        guard openedEditor else { throw ocrFailure("Bounded bottom-edge gestures did not open Smart Stack Edit") }
        RunLoop.current.run(until: Date().addingTimeInterval(0.6))
        var editor = try ocrFrame("edit-stack", system: system, app: app)
        for _ in 0..<2 where !hasOCR(editor, labels: ["Your Widgets"]) {
            RunLoop.current.run(until: Date().addingTimeInterval(0.3))
            editor = try ocrFrame("edit-stack", system: system, app: app)
        }
        guard hasOCR(editor, labels: ["Your Widgets"]) else {
            captureSystem("missing-your-widgets-before-plus", system: system, app: app)
            throw ocrFailure("Actual Your Widgets editor must be established before Plus")
        }
        captureSystem("native-edit-mode", system: system, app: app, includeAX: false)
        let addLabels = ["Add Widget", "Add Widgets", "Add", "+", "Добавить виджет", "Добавить"]
        if let add = systemControl(system, labels: addLabels, timeout: 0.3) {
            tapSystemControl(add)
        } else {
            let freshEditor = try ocrFrame("edit-stack", system: system, app: app)
            guard hasOCR(freshEditor, labels: ["Your Widgets"]), Date().timeIntervalSince(freshEditor.time) < 5 else {
                throw ocrFailure("Fresh actual Your Widgets guard failed; measured Plus must not be tapped")
            }
            // Actual run 46323943611 / 409A716F PNG: native Your Widgets
            // plus center (105.5,112.5)pt, authorized as (105,112.5).
            XCTAssertEqual(app.state, .notRunning); XCTAssertEqual(system.state, .runningForeground)
            captureSystem("measured-plus-before-tap", system: system, app: app, includeAX: false)
            system.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 105, dy: 112.5)).tap()
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        captureSystem("native-widget-picker", system: system, app: app)
        try finishOCRWidgetInstallation(system: system, app: app)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15), "The actual native widget must activate its containing app.")
        let finish = assertRecording(app)
        capture("watch-widget-recording", app: app)
        Thread.sleep(forTimeInterval: 2); finish.tap()
        let start = app.buttons["watch-start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 10)); assertSavedCapture(app)
        capture("watch-widget-recording-saved", app: app)
        app.terminate(); app.launch()
        XCTAssertTrue(start.waitForExistence(timeout: 15)); assertSavedCapture(app)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 3))
        var persistedPainted = false
        for _ in 0..<3 {
            // AX can be ready while watchOS still displays its launch spinner.
            // Read the actual compositor image using the proven host OCR.
            let persisted = try ocrFrame("persisted-app", system: system, app: app)
            if Date().timeIntervalSince(persisted.time) < 5,
               try ocrMatch(persisted, labels: ["Записать встречу"]) != nil,
               try ocrMatch(persisted, labels: ["На часах: 1"]) != nil {
                let evidence = XCTAttachment(string: "Actual persisted app painted: OCR id=\(persisted.id), SHA=\(persisted.hash), viewport=\(persisted.viewport); unique Start and pending1 labels >=0.75. No UI action was performed by this OCR stage.")
                evidence.name = "watch-widget-persisted-paint-proof"; evidence.lifetime = .keepAlways; add(evidence)
                persistedPainted = true; break
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        }
        guard persistedPainted else {
            captureSystem("persisted-app-not-painted", system: system, app: app)
            throw ocrFailure("Persisted app did not paint both real labels in bounded OCR frames")
        }
        XCTAssertEqual(app.state, .runningForeground)
        let persistedImage = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        persistedImage.name = "watch-widget-recording-persisted"; persistedImage.lifetime = .keepAlways; add(persistedImage)
        let proof = XCTAttachment(string: "Actual native Smart Stack widget tap from a terminated app reached real AVAudioRecorder, finalized playable AAC >=2s, pending1, and retained it after normal restart. The actual persisted compositor frame was also verified with unique Start and pending1 labels.")
        proof.name = "watch-widget-actual-path-proof"; proof.lifetime = .keepAlways; add(proof)
    }
}
