import XCTest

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
        let ax = XCTAttachment(string: "DIAGNOSTICS ONLY; no widget launch proof. phase=\(phase), system=\(ProcessInfo.processInfo.environment["DOOMPILE_WATCH_SYSTEM_BUNDLE"] ?? ""), systemState=\(system.state.rawValue), appState=\(app.state.rawValue), systemFrame=\(frame)\n" + tree)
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
    private func assertRecording(_ app: XCUIApplication) -> XCUIElement {
        let finish = app.buttons["watch-finish-recording"]
        if !finish.waitForExistence(timeout: 3) {
            let neutralHeader = app.staticTexts["Встреча"].firstMatch
            XCTAssertTrue(neutralHeader.waitForExistence(timeout: 3))
            neutralHeader.tap() // Permission monitor trigger; never taps Start.
        }
        XCTAssertTrue(finish.waitForExistence(timeout: 20), "The real AVAudioRecorder must start; a simulated recording is not accepted.")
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
        capture("watch-idle", app: app)
        start.tap()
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
        Thread.sleep(forTimeInterval: 2)
        finish.tap()
        XCTAssertTrue(start.waitForExistence(timeout: 15)); assertSavedCapture(app)
        capture("watch-recording-saved", app: app)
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
        system.windows.firstMatch.swipeUp()
        captureSystem("smart-stack-before-edit", system: system, app: app, includeAX: false)
        if let edit = systemControl(system, labels: ["Edit", "Изменить"], timeout: 3) {
            tapSystemControl(edit)
        } else {
            // Measured from actual source e53e532 / run 46322783144,
            // AAA910C2 PNG: Edit center (105,237) in 211x257 points.
            let frame = system.frame
            XCTAssertEqual(frame.minX, 0, accuracy: 0.5); XCTAssertEqual(frame.minY, 0, accuracy: 0.5)
            XCTAssertEqual(frame.width, 211, accuracy: 0.5); XCTAssertEqual(frame.height, 257, accuracy: 0.5)
            XCTAssertEqual(app.state, .notRunning); XCTAssertEqual(system.state, .runningForeground)
            captureSystem("measured-edit-before-tap", system: system, app: app, includeAX: false)
            system.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 105, dy: 237)).tap()
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.8))
        captureSystem("native-edit-mode", system: system, app: app, includeAX: false)
        let addLabels = ["Add Widget", "Add Widgets", "Add", "+", "Добавить виджет", "Добавить"]
        if let add = systemControl(system, labels: addLabels, timeout: 0.8) {
            tapSystemControl(add)
        } else {
            // Actual run 46323943611 / 409A716F PNG: native Your Widgets
            // plus center (105.5,112.5)pt, authorized as (105,112.5).
            let frame = system.frame
            XCTAssertEqual(frame.minX, 0, accuracy: 0.5); XCTAssertEqual(frame.minY, 0, accuracy: 0.5)
            XCTAssertEqual(frame.width, 211, accuracy: 0.5); XCTAssertEqual(frame.height, 257, accuracy: 0.5)
            XCTAssertEqual(app.state, .notRunning); XCTAssertEqual(system.state, .runningForeground)
            captureSystem("measured-plus-before-tap", system: system, app: app, includeAX: false)
            system.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 105, dy: 112.5)).tap()
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        captureSystem("native-widget-picker", system: system, app: app)
        var ownApp = systemControl(system, labels: ["Doompile"], timeout: 1)
        if ownApp == nil, let allApps = systemControl(system, labels: ["All Apps", "Apps", "Все приложения"], timeout: 0.3) {
            tapSystemControl(allApps)
            ownApp = systemControl(system, labels: ["Doompile"], timeout: 0.5)
        }
        let semanticPicker = systemControl(system, labels: ["Widgets", "Widget Gallery", "All Apps", "Виджеты"], timeout: 0.3) != nil
        if semanticPicker {
            for _ in 0..<3 where ownApp == nil {
                system.windows.firstMatch.swipeUp()
                ownApp = systemControl(system, labels: ["Doompile"], timeout: 0.5)
            }
        }
        guard let ownApp else {
            captureSystem("missing-own-app-in-picker", system: system, app: app)
            XCTFail("Actual native picker has no unique visible Doompile entry; inspect captured AX."); return
        }
        tapSystemControl(ownApp)
        captureSystem("own-widget-gallery", system: system, app: app, includeAX: false)
        if let add = systemControl(system, labels: addLabels, timeout: 1) {
            tapSystemControl(add)
        } else if let configuration = systemControl(system, labels: ["Запись встречи"], timeout: 1) {
            tapSystemControl(configuration)
            if let add = systemControl(system, labels: addLabels, timeout: 1) { tapSystemControl(add) }
        }
        var finishedEditing = false
        if let done = systemControl(system, labels: ["Done", "Готово"], timeout: 1) {
            tapSystemControl(done); finishedEditing = true
        }
        guard finishedEditing || systemControl(system, labels: ["Edit", "Изменить"], timeout: 1) != nil else {
            captureSystem("unconfirmed-smart-stack-after-picker", system: system, app: app)
            XCTFail("Picker did not return to the actual Smart Stack; never use a gallery preview as cold-tap proof."); return
        }
        XCTAssertEqual(app.state, .notRunning, "Native widget installation must not launch the application.")
        var widget = systemControl(system, labels: ["Записать встречу в Doompile", "Записать встречу"], timeout: 2)
        for _ in 0..<2 where widget == nil {
            system.windows.firstMatch.swipeUp()
            widget = systemControl(system, labels: ["Записать встречу в Doompile", "Записать встречу"], timeout: 0.5)
        }
        captureSystem("actual-widget-before-cold-tap", system: system, app: app)
        guard let widget else {
            XCTFail("No unique installed recording widget is visible/hittable; no cold-launch proof."); return
        }
        XCTAssertEqual(app.state, .notRunning)
        tapSystemControl(widget)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15), "The actual native widget must activate its containing app.")
        let finish = assertRecording(app)
        capture("watch-widget-recording", app: app)
        Thread.sleep(forTimeInterval: 2); finish.tap()
        let start = app.buttons["watch-start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 10)); assertSavedCapture(app)
        capture("watch-widget-recording-saved", app: app)
        app.terminate(); app.launch()
        XCTAssertTrue(start.waitForExistence(timeout: 15)); assertSavedCapture(app)
        capture("watch-widget-recording-persisted", app: app)
        let proof = XCTAttachment(string: "Actual native Smart Stack widget tap from a terminated app reached real AVAudioRecorder, finalized playable AAC >=2s, pending1, and retained it after normal restart. Run remains diagnostic-only pending capture review.")
        proof.name = "watch-widget-actual-path-proof"; proof.lifetime = .keepAlways; add(proof)
        XCTFail("DIAGNOSTICS ONLY: review actual widget picker/cold-recording captures before enabling the product gate.")
    }
}
