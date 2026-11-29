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
    @MainActor private func captureSystem(_ phase: String, system: XCUIApplication, app: XCUIApplication) {
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = "watch-widget-discovery-" + phase; image.lifetime = .keepAlways; add(image)
        let running = system.state != .notRunning
        let frame = running ? String(describing: system.frame) : "unavailable"
        let tree = running ? system.debugDescription : "Inventory-selected shell is not running."
        let ax = XCTAttachment(string: "DIAGNOSTICS ONLY; no widget launch proof. phase=\(phase), system=\(ProcessInfo.processInfo.environment["DOOMPILE_WATCH_SYSTEM_BUNDLE"] ?? ""), systemState=\(system.state.rawValue), appState=\(app.state.rawValue), systemFrame=\(frame)\n" + tree)
        ax.name = "watch-widget-discovery-ax-" + phase; ax.lifetime = .keepAlways; add(ax)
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
        captureSystem("before-crown", system: system, app: app)
        XCTAssertNotEqual(system.state, .notRunning, "The actual installed shell must already run; never launch or activate a system helper.")
        XCUIDevice.shared.press(.home)
        captureSystem("crown-1", system: system, app: app)
        XCUIDevice.shared.press(.home)
        captureSystem("crown-2", system: system, app: app)
        if system.state == .runningForeground {
            let window = system.windows.firstMatch
            if window.exists && window.frame.width.isFinite && window.frame.width > 0 && window.frame.height.isFinite && window.frame.height > 0 {
                // Exploratory documented upward gesture only. Actual captures
                // decide whether this is the watch face or Smart Stack.
                window.swipeUp()
                captureSystem("upward-gesture", system: system, app: app)
            }
        }
        XCTAssertEqual(app.state, .notRunning, "Discovery must never activate the product app or hit its Start button.")
        XCTFail("DIAGNOSTICS ONLY: inspect the real Watch shell AX/screens before selecting widget picker controls. No cold widget tap, recording, or release proof yet.")
    }
}
