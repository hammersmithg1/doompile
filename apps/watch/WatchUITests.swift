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
        capture("watch-recording", app: app)
        Thread.sleep(forTimeInterval: 2)
        finish.tap()
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["На часах: 1"].waitForExistence(timeout: 10))
        capture("watch-recording-saved", app: app)
        app.terminate(); app.launch()
        XCTAssertTrue(start.waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["На часах: 1"].exists)
        capture("watch-recording-persisted", app: app)
    }
}
