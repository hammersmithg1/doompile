import XCTest

final class WatchUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false; executionTimeAllowance = 90 }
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
    func testRecordingLaunchControl() throws {
        let app = application()
        defer { cleanup(app) }
        app.launch()
        let start = app.buttons["watch-start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 20))
        XCTAssertTrue(start.isHittable)
        XCTAssertTrue(app.staticTexts["Запись сохранится на часах. iPhone может быть не рядом."].exists)
        capture("watch-idle", app: app)
        app.terminate()
        app.open(URL(string: "doompile-watch://record")!)
        let finish = app.buttons["watch-finish-recording"]
        XCTAssertTrue(finish.waitForExistence(timeout: 20), "The complication URL must cold-launch the app and start the real microphone recorder.")
        capture("watch-complication-recording", app: app)
        finish.tap()
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        app.terminate(); app.launch()
        XCTAssertTrue(start.waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["На часах: 1"].exists, "Deep-link launch must retain the same isolated recording dataset.")
    }
    func testRecordAndFinish() throws {
        let app = application()
        defer { cleanup(app) }
        let permission = addUIInterruptionMonitor(withDescription: "Microphone permission") { alert in
            for name in ["Разрешить", "Allow", "OK", "ОК"] {
                let button = alert.buttons[name]
                if button.exists { button.tap(); return true }
            }
            return false
        }
        defer { removeUIInterruptionMonitor(permission) }
        app.launch()
        let start = app.buttons["watch-start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 20)); start.tap()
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
        app.open(URL(string: "doompile-watch://review-account?owner=" + UUID().uuidString.lowercased())!)
        XCTAssertTrue(finish.waitForExistence(timeout: 10), "Receiving the first phone account context must not stop an unassigned meeting recording.")
        Thread.sleep(forTimeInterval: 2)
        finish.tap()
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        let saved = app.staticTexts["На часах: 1"]
        XCTAssertTrue(saved.waitForExistence(timeout: 10))
        let value = saved.value as? String ?? ""
        XCTAssertTrue(value.hasSuffix("готово"), "The finalized AAC file must be readable by AVAudioPlayer.")
        XCTAssertGreaterThanOrEqual(Int(value.split(separator: " ").first ?? "") ?? 0, 2, "The finalized recording must contain the actual captured duration.")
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
