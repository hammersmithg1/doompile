import XCTest

final class WatchUITests: XCTestCase {
    private var permissionMonitor: NSObjectProtocol?
    override func setUpWithError() throws {
        continueAfterFailure = false; executionTimeAllowance = 90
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
    private func application() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--doompile-watch-review"]
        app.launchEnvironment["DOOMPILE_WATCH_REVIEW_KEY"] = UUID().uuidString
        return app
    }
    private func cleanup(_ app: XCUIApplication) {
        app.terminate(); app.launchArguments.append("--doompile-watch-cleanup"); app.launch(); app.terminate()
    }
    private func capture(_ name: String, app: XCUIApplication) {
        let image = XCTAttachment(screenshot: app.screenshot()); image.name = name; image.lifetime = .keepAlways; add(image)
    }
    /// Host IPC is entirely inside this UITest runner's Documents. No app hook
    /// launches a URL, and a host ACK is never treated as recording evidence.
    private func openFromSimulatorHost(_ action: String, owner: String? = nil) throws {
        let environment = ProcessInfo.processInfo.environment
        guard let nonce = environment["DOOMPILE_WATCH_DRIVER_NONCE"], UUID(uuidString: nonce) != nil,
              let device = environment["DOOMPILE_WATCH_DRIVER_DEVICE"], UUID(uuidString: device) != nil,
              environment["SIMULATOR_UDID"]?.lowercased() == device.lowercased() else {
            throw NSError(domain: "WatchPreview", code: 1, userInfo: [NSLocalizedDescriptionKey: "Missing explicit runner environment or wrong owned Simulator"])
        }
        let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("DoompileWatchDriver", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let requestID = UUID().uuidString.lowercased()
        var request: [String: Any] = ["schema": 1, "nonce": nonce, "requestID": requestID, "action": action]
        if let owner { request["owner"] = owner }
        try JSONSerialization.data(withJSONObject: request).write(to: folder.appendingPathComponent("request-" + requestID + ".json"), options: .atomic)
        let response = folder.appendingPathComponent("response-" + requestID + ".json")
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline {
            if FileManager.default.fileExists(atPath: response.path) {
                guard let value = try JSONSerialization.jsonObject(with: Data(contentsOf: response)) as? [String: Any],
                      value["schema"] as? Int == 1, value["nonce"] as? String == nonce,
                      value["requestID"] as? String == requestID else {
                    throw NSError(domain: "WatchPreview", code: 2, userInfo: [NSLocalizedDescriptionKey: "Invalid Simulator host acknowledgement"])
                }
                guard value["ok"] as? Bool == true else {
                    throw NSError(domain: "WatchPreview", code: 3, userInfo: [NSLocalizedDescriptionKey: value["error"] as? String ?? "Simulator URL delivery failed"])
                }
                let proof = XCTAttachment(string: "Host simctl accepted action=\(action), request=\(requestID), ownedSimulator=\(device). Actual UI and AAC assertions remain independent; no physical WCSession transfer is simulated.")
                proof.name = "watch-host-url-delivery"; proof.lifetime = .keepAlways; add(proof)
                return
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        throw NSError(domain: "WatchPreview", code: 4, userInfo: [NSLocalizedDescriptionKey: "Simulator host URL acknowledgement timed out"])
    }
    private func assertSavedCapture(_ app: XCUIApplication) {
        let saved = app.staticTexts["На часах: 1"]
        XCTAssertTrue(saved.waitForExistence(timeout: 10))
        let value = saved.value as? String ?? ""
        XCTAssertTrue(value.hasSuffix("готово"), "The finalized AAC file must be readable by AVAudioPlayer.")
        XCTAssertGreaterThanOrEqual(Int(value.split(separator: " ").first ?? "") ?? 0, 2, "The finalized recording must contain the actual captured duration.")
    }
    func testRecordingLaunchControl() throws {
        // Normal storage is safe only because the host owns a NEW Simulator and
        // its fresh installation, then deletes that exact device in finally.
        // A URL-only cold launch cannot inherit XCUIApplication review args/env.
        let app = XCUIApplication()
        app.launchArguments = []; app.launchEnvironment = [:]
        defer { app.terminate() }
        XCTAssertEqual(app.state, .notRunning, "The record URL must be the first app launch of this case.")
        try openFromSimulatorHost("record")
        let finish = app.buttons["watch-finish-recording"]
        if !finish.waitForExistence(timeout: 3) { app.tap() }
        XCTAssertTrue(finish.waitForExistence(timeout: 20), "The complication URL must cold-launch the app and start the real microphone recorder.")
        capture("watch-complication-recording", app: app)
        Thread.sleep(forTimeInterval: 2)
        finish.tap()
        let start = app.buttons["watch-start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        assertSavedCapture(app)
        app.terminate(); app.launch()
        XCTAssertTrue(start.waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["На часах: 1"].exists, "Deep-link launch must retain the recording in this fresh owned installation.")
        capture("watch-complication-persisted", app: app)
    }
    func testRecordAndFinish() throws {
        let app = application()
        defer { cleanup(app) }
        app.launch()
        let start = app.buttons["watch-start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 20)); XCTAssertTrue(start.isHittable)
        XCTAssertTrue(app.staticTexts["Запись сохранится на часах. iPhone может быть не рядом."].exists)
        capture("watch-idle", app: app)
        start.tap()
        let finish = app.buttons["watch-finish-recording"]
        if !finish.waitForExistence(timeout: 3) { app.tap() }
        XCTAssertTrue(finish.waitForExistence(timeout: 20), "The real AVAudioRecorder must start; a simulated recording is not accepted.")
        let window = app.windows.firstMatch
        let viewport = window.exists ? window.frame : app.frame
        let geometry = XCTAttachment(string: "viewport=\(viewport); finish=\(finish.frame)")
        geometry.name = "watch-finish-geometry"; geometry.lifetime = .keepAlways; add(geometry)
        XCTAssertTrue(viewport.height.isFinite && viewport.height > 0)
        XCTAssertGreaterThanOrEqual(finish.frame.height, 44)
        XCTAssertGreaterThanOrEqual(finish.frame.minY, viewport.minY)
        XCTAssertLessThanOrEqual(finish.frame.maxY, viewport.maxY, "The complete Stop button must stay inside the visible Watch viewport.")
        capture("watch-recording", app: app)
        XCTAssertEqual(app.state, .runningForeground)
        try openFromSimulatorHost("review-account", owner: UUID().uuidString.lowercased())
        XCTAssertTrue(finish.waitForExistence(timeout: 10), "Receiving the first phone account context must not stop an unassigned meeting recording.")
        Thread.sleep(forTimeInterval: 2)
        finish.tap()
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        assertSavedCapture(app)
        capture("watch-recording-saved", app: app)
        let unassigned = app.staticTexts["Аккаунт для записи можно выбрать на iPhone."]
        for _ in 0..<3 where !unassigned.exists { app.scrollViews.firstMatch.swipeUp() }
        XCTAssertTrue(unassigned.exists, "An arriving account context must not retroactively claim the recording.")
        capture("watch-unassigned-after-context", app: app)
        app.terminate(); app.launch()
        XCTAssertTrue(start.waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["На часах: 1"].exists)
        capture("watch-recording-persisted", app: app)
    }
}
