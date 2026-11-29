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
    @MainActor private func openSystemURL(_ url: URL) {
        let proof = XCTAttachment(string: "Actual Watch-capable public API: XCUIDevice.shared.system.open(\(url.absoluteString)). UI and AAC assertions remain independent; no physical WCSession transfer is simulated.")
        proof.name = "watch-system-url-attempt"; proof.lifetime = .keepAlways; add(proof)
        XCUIDevice.shared.system.open(url)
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
    @MainActor func testAccountContextPreservesRecording() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let scope = environment["DOOMPILE_WATCH_CONTEXT_SCOPE"], UUID(uuidString: scope) != nil,
              let owner = environment["DOOMPILE_WATCH_CONTEXT_OWNER"], UUID(uuidString: owner) != nil else {
            throw NSError(domain: "WatchPreview", code: 1, userInfo: [NSLocalizedDescriptionKey: "Missing host-owned context scope and expected account"])
        }
        let app = application(scope: scope)
        // Leave this one test scope for host-only journal inspection. The host
        // deletes its entire owned Simulator after collecting the real files.
        defer { app.terminate() }
        app.launch()
        let start = app.buttons["watch-start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 20)); start.tap()
        let finish = assertRecording(app)
        capture("watch-context-recording", app: app)
        XCTAssertEqual(app.state, .runningForeground)
        openSystemURL(URL(string: "doompile-watch://review-account?owner=" + owner)!)
        XCTAssertTrue(finish.waitForExistence(timeout: 10), "Receiving the first phone account context must not stop an unassigned meeting recording.")
        Thread.sleep(forTimeInterval: 2)
        finish.tap()
        XCTAssertTrue(start.waitForExistence(timeout: 15)); assertSavedCapture(app)
        let unassigned = app.staticTexts["Аккаунт для записи можно выбрать на iPhone."]
        for _ in 0..<3 where !unassigned.exists { app.scrollViews.firstMatch.swipeUp() }
        XCTAssertTrue(unassigned.exists, "An arriving account context must not retroactively claim the recording.")
        capture("watch-unassigned-after-context", app: app)
        for _ in 0..<3 where !start.isHittable { app.scrollViews.firstMatch.swipeDown() }
        XCTAssertTrue(start.isHittable); start.tap()
        let secondFinish = assertRecording(app)
        Thread.sleep(forTimeInterval: 2); secondFinish.tap()
        XCTAssertTrue(start.waitForExistence(timeout: 15)); assertSavedCapture(app, count: 2)
        capture("watch-context-next-recording-saved", app: app)
        app.terminate(); app.launch()
        XCTAssertTrue(start.waitForExistence(timeout: 20)); assertSavedCapture(app, count: 2)
        capture("watch-context-recording-persisted", app: app)
    }
    @MainActor func testRecordingLaunchControl() throws {
        // A new owned Simulator/install isolates normal storage. URL-only cold
        // launch cannot inherit XCUIApplication review arguments/environment.
        let app = XCUIApplication()
        app.launchArguments = []; app.launchEnvironment = [:]
        defer { app.terminate() }
        XCTAssertEqual(app.state, .notRunning, "The record URL must be the first app launch of this case.")
        openSystemURL(URL(string: "doompile-watch://record")!)
        let finish = assertRecording(app)
        capture("watch-complication-recording", app: app)
        Thread.sleep(forTimeInterval: 2)
        finish.tap()
        let start = app.buttons["watch-start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 15)); assertSavedCapture(app)
        app.terminate(); app.launch()
        XCTAssertTrue(start.waitForExistence(timeout: 20)); assertSavedCapture(app)
        capture("watch-complication-persisted", app: app)
    }
}
