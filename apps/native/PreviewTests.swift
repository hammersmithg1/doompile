import XCTest
import CoreGraphics
import AVFAudio
import AVFoundation
import ImageIO
#if os(iOS)
import CryptoKit
import Darwin
#endif
#if os(macOS)
import AppKit
#endif

/// Small, independently selectable checks for the cached native preview runner.
/// Uses the production UI with a disposable, offline review storage namespace.
final class PreviewTests: XCTestCase {
    private var app: XCUIApplication!
    private var startedAt = Date()
    private var resetWorkspaceAfterTest = false
    private var skipsContainingAppLifecycle = false
#if os(iOS)
    private var keyboardIntroductionProbed = false
#endif

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
        startedAt = Date()
        resetWorkspaceAfterTest = false
        skipsContainingAppLifecycle = false
#if os(iOS)
        keyboardIntroductionProbed = false
#endif
        app = XCUIApplication()
        app.launchEnvironment["DOOMPILE_UI_TESTING"] = "1"
        app.launchEnvironment["DOOMPILE_REVIEW_STORAGE_KEY"] = "doompile:v2:https://preview.invalid:\(UUID().uuidString.lowercased())"
    }

    override func tearDown() {
        if !skipsContainingAppLifecycle, (testRun?.failureCount ?? 0) > 0, app.state == .runningForeground {
            capture("preview-failure")
#if os(macOS)
            let fullScreen = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            fullScreen.name = "preview-failure-system-screen"
            fullScreen.lifetime = .keepAlways
            add(fullScreen)
#endif
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "preview-failure-accessibility"
            tree.lifetime = .keepAlways
            add(tree)
        }
        if !skipsContainingAppLifecycle { app.terminate() }
        if !skipsContainingAppLifecycle && (resetWorkspaceAfterTest || (testRun?.failureCount ?? 0) > 0) {
            // Failure captures above retain the original state. The guarded
            // Debug reset removes only this UUID review account's audio/cache.
            app.launchArguments = ["--doompile-review", "--doompile-dark", "--doompile-reset"]
            app.launch()
            XCTAssertTrue(control("nav-daily").waitForExistence(timeout: 40),
                          "The review reset must finish before disposing the test dataset")
            let composer = control("daily-composer")
            require(composer, "the empty composer after the same-owner reset")
            let draft = composer.value as? String
            XCTAssertTrue(draft == nil || draft == "" || draft == composer.placeholderValue,
                          "The preview reset must clear the quick draft")
            XCTAssertFalse(control("daily-task-input").exists)
            waitForRecordingIdle()
            XCTAssertFalse(control("recording-result").exists,
                           "The reset must leave no retained recording result or recovery error")
            XCTAssertEqual(app.buttons.matching(NSPredicate(format:
                "identifier BEGINSWITH %@", "daily-capture-")).count, 0,
                           "The same-owner reset must remove this case's daily captures")
            control("nav-notes").tap()
            require(control("create-note"), "the empty own-note tree after the guarded reset")
            XCTAssertEqual(app.buttons.matching(NSPredicate(format:
                "identifier MATCHES %@", "note-[0-9a-f-]{36}")).count, 0,
                           "The same-owner reset must remove this case's own notes")
            app.terminate()
#if os(iOS) && targetEnvironment(simulator)
            if app.launchEnvironment["DOOMPILE_REVIEW_CALENDAR_EVENT"] != nil {
                app.resetAuthorizationStatus(for: .calendar)
            }
            if name.contains("testPeoplePreview") {
                app.resetAuthorizationStatus(for: .contacts)
            }
#endif
        }
        let timing = XCTAttachment(string: String(format: "Elapsed: %.2f seconds", Date().timeIntervalSince(startedAt)))
        timing.name = "preview-duration"
        timing.lifetime = .keepAlways
        add(timing)
        super.tearDown()
    }

    private func control(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

#if os(iOS)
    /// Exercise the installed extension in Safari itself, including user grants.
    /// The synthetic query and its tab belong to this isolated Simulator only.
    func testSafariPermissionsPreview() {
        runSafariSearchPreview(.permissions)
    }

    func testSafariSearchPreview() {
        runSafariSearchPreview(.search)
    }

    func testSafariSearchRecoveryPreview() {
        runSafariSearchPreview(.recovery)
    }

    private enum SafariStage { case permissions, search, recovery }

    private func runSafariSearchPreview(_ stage: SafariStage) {
        // Both cases run serially against one disposable Simulator. XCTest
        // rounds timeouts up to minutes. The host checks both exact durations
        // with teardown and prewarm against the shared four minutes.
        skipsContainingAppLifecycle = true
        executionTimeAllowance = 180
        let recovery = stage == .recovery
        let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        let articleHeading = "GigaChat 3.5 Reasoning: Russia’s first open-weights reasoning model"
        let extensionName = "Agentic Search"
        var hostLaunched = false
        var restoreProvider = false
        var appearanceSession: [String: Any]?
        var verifiedAppearance = "unverified"
        var ownsTab = false
        var ownsArticle = true
        var observedSearchRedirect = false
        var failure: String?
        func evidence(_ name: String, _ application: XCUIApplication) {
            let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            screenshot.name = name
            screenshot.lifetime = .keepAlways
            add(screenshot)
        }
        func fail(_ message: String, _ name: String, _ application: XCUIApplication) {
            failure = failure ?? message
            evidence(name, application)
            var recordedForeground = false
            func diagnostics(_ label: String, _ candidate: XCUIApplication) {
                let state = candidate.state
                // Only collect a foreground native hierarchy. Safari may
                // contain page text or an address marked with the query.
                let detail: String
                if candidate === safari {
                    detail = "Safari state=\(state.rawValue); \(name)"
                } else if state == .runningForeground && !recordedForeground {
                    recordedForeground = true
                    detail = candidate.debugDescription
                } else {
                    detail = "Application state=\(state.rawValue); background hierarchy not queried"
                }
                let tree = XCTAttachment(string: detail)
                tree.name = name + "-" + label + "-accessibility"
                tree.lifetime = .keepAlways
                add(tree)
            }
            diagnostics("current", application)
            for (label, other) in [("settings", settings), ("browser", safari)] where other !== application {
                diagnostics(label, other)
            }
        }
        func row(_ label: String) -> XCUIElement {
            settings.staticTexts[label].firstMatch
        }
        func pageMenuButton() -> XCUIElement {
            safari.buttons.matching(NSPredicate(format:
                "identifier IN %@ OR label IN %@",
                ["PageMenuButton", "PageFormatMenuButton"], ["Page Menu", "Page Settings"])).firstMatch
        }
        func tabsButton() -> XCUIElement {
            safari.buttons.matching(NSPredicate(format:
                "identifier IN %@ OR label IN %@",
                ["TabOverviewButton", "TabSwitcherButton"], ["Tabs", "Tab Overview", "All Tabs"])).firstMatch
        }
        func moreButton() -> XCUIElement {
            safari.otherElements["CapsuleViewController"].buttons["More"].firstMatch
        }
        func safariIntroductionVisible() -> Bool {
            let popover = safari.popovers.firstMatch
            return popover.exists && popover.staticTexts["View Bookmarks, Share Menu, and Open Tabs"].exists
        }
        func dismissSafariIntroduction() -> Bool {
            let popover = safari.popovers.firstMatch
            let tip = popover.staticTexts["View Bookmarks, Share Menu, and Open Tabs"].firstMatch
            guard popover.exists && tip.exists else { return true }
            // The observed first-launch tip obscures both native toolbar menus.
            // Its exact close identifier cannot match the address StopButton.
            let close = popover.buttons["xmark.circle.fill"].firstMatch
            guard close.exists && close.isHittable else {
                fail("Safari's identified first-use tip must expose its own close button",
                     "safari-introduction-close-unavailable", safari)
                return false
            }
            close.tap()
            if !safariIntroductionVisible() { return true }
            let gone = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                !safariIntroductionVisible()
            }, object: nil)
            guard XCTWaiter.wait(for: [gone], timeout: 3) == .completed else {
                fail("Safari's first-use tip must dismiss before using toolbar menus",
                     "safari-introduction-still-visible", safari)
                return false
            }
            return true
        }
        struct PageControls {
            struct Control {
                let frame: CGRect
                let enabled: Bool
            }
            let frame: CGRect
            var matches: [String: [Control]] = [:]

            func only(_ text: String) -> Control? {
                guard let items = matches[text], items.count == 1 else { return nil }
                return items.first
            }
        }
        // A series of remote AX queries can span a status change or consume
        // the article's entire timeout. Keep only the expected controls from
        // one WebView snapshot in memory. Never attach a page tree or URL.
        func pageControls(_ page: XCUIElement, text: Set<String>,
                          buttons: Set<String> = [], links: Set<String> = []) -> PageControls? {
            guard let current = try? page.snapshot(), finitePositive(current.frame) else { return nil }
            var result = PageControls(frame: current.frame)
            var stack = current.children
            while let item = stack.popLast() {
                stack.append(contentsOf: item.children)
                let label = item.label
                if (item.elementType == .staticText && text.contains(label))
                    || (item.elementType == .button && buttons.contains(label))
                    || (item.elementType == .link && links.contains(label)) {
                    result.matches[label, default: []].append(.init(frame: item.frame, enabled: item.isEnabled))
                }
            }
            return result
        }
        func awaitSafariPage(until deadline: Date, ready: @escaping () -> Bool) -> Bool {
            // The first-use tip can arrive as the article loads. Dismiss it
            // before waiting for a form timeout or traversing a large WebView.
            // Both waits share the original deadline.
            for _ in 0...1 {
                var tip = false
                let arrived = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                    tip = safariIntroductionVisible()
                    return tip || ready()
                }, object: nil)
                guard XCTWaiter.wait(for: [arrived], timeout: max(0, deadline.timeIntervalSinceNow)) == .completed
                    else { return false }
                if !tip { return true }
                guard dismissSafariIntroduction() else { return false }
            }
            return Date() < deadline && ready()
        }
        func addressField() -> XCUIElement {
            let predicate = NSPredicate(format:
                "identifier == %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@",
                "URL", "Address", "Search")
            let field = safari.textFields.matching(predicate).firstMatch
            return field.exists ? field : safari.searchFields.matching(predicate).firstMatch
        }
        func prepareSafariNavigation() -> Bool {
            guard loadAppearanceSession() else { return false }
            // Settings grants are complete. Launch Safari now through the
            // fixed public CLI bridge, avoiding its >30s background watchdog.
            guard requestSafariAction("launch_safari") else { return false }
            // Activate through XCTest after the verified simctl launch.
            // Waiting alone reported notRunning over a visible Start Page.
            safari.activate()
            guard safari.wait(for: .runningForeground, timeout: 10) else {
                fail("Safari must reach the foreground before opening the probe URL",
                     "safari-startup-foreground-missing", safari)
                return false
            }
            guard dismissSafariIntroduction() else { return false }
            let window = safari.windows.firstMatch
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                let address = addressField()
                guard window.exists && address.exists && address.isHittable else { return false }
                return finitePositive(window.frame)
            }, object: nil)
            guard XCTWaiter.wait(for: [ready], timeout: 10) == .completed else {
                fail("Safari must expose its native window and visible address field before navigation",
                     "safari-startup-window-missing", safari)
                return false
            }
            return true
        }
        func popupView() -> XCUIElement {
            safari.webViews.matching(NSPredicate(format: "label == %@", extensionName)).firstMatch
        }
        func openSearchPopup() -> XCUIElement? {
            for attempt in 0...1 {
                guard dismissSafariIntroduction() else { return nil }
                let pageMenu = pageMenuButton()
                guard (pageMenu.exists || pageMenu.waitForExistence(timeout: 5)) && pageMenu.isHittable else {
                    if attempt == 0 && safariIntroductionVisible() { continue }
                    fail("Safari must expose its Page Menu to review the installed extension popup",
                         "safari-page-menu-unavailable", safari)
                    return nil
                }
                // Safari returned {-1,-1} from its element tap despite the
                // visible native button. Use its actual window-relative rect.
                let window = safari.windows.firstMatch
                guard window.exists else {
                    fail("Safari's Page Menu must have an actual native window",
                         "safari-page-menu-window-missing", safari)
                    return nil
                }
                let windowFrame = window.frame
                let buttonFrame = pageMenu.frame
                guard finitePositive(windowFrame), finitePositive(buttonFrame),
                      windowFrame.contains(buttonFrame), pageMenu.isHittable else {
                    fail("Safari's Page Menu button must fit visibly inside its native window",
                         "safari-page-menu-geometry-invalid", safari)
                    return nil
                }
                let point = CGPoint(x: buttonFrame.midX, y: buttonFrame.midY)
                let offset = CGVector(dx: point.x - windowFrame.minX, dy: point.y - windowFrame.minY)
                let geometry = XCTAttachment(string:
                    "NativeWindow=\(windowFrame); PageMenuButton=\(buttonFrame); screenPoint=\(point); windowOffset=\(offset); attempt=\(attempt)")
                geometry.name = "safari-page-menu-tap-geometry"
                geometry.lifetime = .keepAlways
                add(geometry)
                window.coordinate(withNormalizedOffset: .zero).withOffset(offset).tap()
                // Safari uses manifest.short_name and a Cell in this menu.
                let menu = safari.otherElements["PageFormatMenu"]
                let action = menu.cells.matching(NSPredicate(format:
                    "label == %@", extensionName)).firstMatch
                guard (action.exists || action.waitForExistence(timeout: 5)) && action.isHittable else {
                    let menuAbsent = !menu.exists && safari.webViews.staticTexts[articleHeading].exists
                    if attempt == 0 && (safariIntroductionVisible() || menuAbsent) { continue }
                    fail("The enabled search extension must have an action in Safari's extension menu",
                         "safari-popup-action-unavailable", safari)
                    return nil
                }
                action.tap()
                let popup = popupView()
                let link = popup.links["Настроить в Doompile"].firstMatch
                let selected = "Выбрано в Doompile."
                var loaded = false
                let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                    if let state = pageControls(popup, text: ["ГигаЧат", selected], links: ["Настроить в Doompile"]),
                       state.only("ГигаЧат") != nil, state.only(selected) != nil,
                       state.only("Настроить в Doompile")?.enabled == true, link.isHittable {
                        loaded = true
                        return true
                    }
                    return safariIntroductionVisible()
                }, object: nil)
                if XCTWaiter.wait(for: [ready], timeout: 10) == .completed && loaded {
                    return link
                }
                // The first-use tip can arrive after the initial menu tap.
                // Retry once on that exact tip or an actually cancelled sheet
                // over the stable, genuine article; never synthesize its UI.
                let cancelled = !safari.navigationBars[extensionName].exists
                    && safari.webViews.staticTexts[articleHeading].exists && pageMenu.exists && pageMenu.isHittable
                if attempt == 0 && (safariIntroductionVisible() || cancelled) { continue }
                break
            }
            fail("The actual Safari popup must load its search setting",
                 "safari-popup-setting-unavailable", safari)
            return nil
        }
        func appearanceFile(_ name: String) -> URL {
            FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("doompile-safari-appearance-" + name + ".json")
        }
        func appearanceJSON(_ name: String) -> [String: Any]? {
            guard let data = try? Data(contentsOf: appearanceFile(name)) else { return nil }
            return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        }
        func loadAppearanceSession() -> Bool {
            if appearanceSession != nil { return true }
            let startedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
            // The one-use .xctestrun is prepared after the host verifies
            // Light mode. A cold simctl lookup can finish after this check.
            let raw = ProcessInfo.processInfo.environment["DOOMPILE_PREVIEW_SAFARI_SESSION"]
            let parsed = raw.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [String: Any]
            let config = parsed ?? [:]
            let selected = (config["simulatorUDID"] as? String).flatMap { UUID(uuidString: $0) }
            let actual = ProcessInfo.processInfo.environment["SIMULATOR_UDID"].flatMap { UUID(uuidString: $0) }
            let nonce = config["nonce"] as? String ?? ""
            let nonceValid = nonce.range(of: "^[0-9a-f]{32}$", options: .regularExpression) != nil
            let branch: String
            if raw == nil { branch = "config_missing" }
            else if parsed == nil { branch = "config_json_invalid" }
            else if config["schema"] as? Int != 1 { branch = "schema_invalid" }
            else if actual == nil { branch = "actual_simulator_missing_or_invalid" }
            else if selected == nil { branch = "selected_simulator_invalid" }
            else if selected != actual { branch = "simulator_mismatch" }
            else if !nonceValid { branch = "nonce_format_invalid" }
            else if config["appearance"] as? String != "light" { branch = "appearance_invalid" }
            else { branch = "ready" }
            let readAtMs = Int64(Date().timeIntervalSince1970 * 1000)
            let timing = XCTAttachment(string:
                "startedAtMs=\(startedAtMs) readAtMs=\(readAtMs) result=\(branch)")
            timing.name = "safari-appearance-session-timing"
            timing.lifetime = .keepAlways
            add(timing)
            guard branch == "ready" else {
                let documents = appearanceFile("config").deletingLastPathComponent()
                let pathHash = SHA256.hash(data: Data(documents.path.utf8)).map { String(format: "%02x", $0) }.joined()
                let diagnostic: [String: Any] = ["branch": branch, "configExists": raw != nil,
                    "jsonObject": parsed != nil, "schemaMatches": config["schema"] as? Int == 1,
                    "actualSimulatorUDID": actual?.uuidString ?? "unavailable",
                    "selectedSimulatorUDID": selected?.uuidString ?? "unavailable",
                    "nonceFormatValid": nonceValid, "appearanceMatches": config["appearance"] as? String == "light",
                    "documentsParentUUID": UUID(uuidString: documents.deletingLastPathComponent().lastPathComponent)?.uuidString ?? "unavailable",
                    "documentsPathSHA256": pathHash]
                if let encoded = try? JSONSerialization.data(withJSONObject: diagnostic, options: [.sortedKeys]),
                   let text = String(data: encoded, encoding: .utf8) {
                    let attachment = XCTAttachment(string: text)
                    attachment.name = "safari-appearance-session-diagnostic"
                    attachment.lifetime = .keepAlways
                    add(attachment)
                }
                fail("The host appearance session must match this actual Simulator and verified Light mode",
                     "safari-appearance-session-invalid", safari)
                return false
            }
            // Bind this runner to the host before the Settings flow. Do not
            // ask it to launch anything. Commands still require the matching
            // configuration in Documents and a fresh acknowledgement.
            do {
                let binding = try JSONSerialization.data(withJSONObject: config)
                try binding.write(to: appearanceFile("binding"), options: .atomic)
            } catch {
                fail("The runner must bind the verified appearance session",
                     "safari-session-binding-failed", safari)
                return false
            }
            appearanceSession = config
            verifiedAppearance = "light"
            return true
        }
        func requestSafariDarkAppearance(dismissPopup: Bool) -> Bool {
            if dismissPopup {
                let done = safari.navigationBars[extensionName].buttons["Done"].firstMatch
                guard done.exists && done.isHittable else {
                    fail("The extension's native sheet must expose its own Done button",
                         "safari-popup-refresh-dismiss-missing", safari)
                    return false
                }
                done.tap()
                let popup = popupView()
                let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                    !popup.exists && !safari.navigationBars[extensionName].exists
                }, object: nil)
                guard XCTWaiter.wait(for: [dismissed], timeout: 3) == .completed else {
                    fail("The actual popup must dismiss before refreshing Safari's appearance",
                         "safari-popup-refresh-still-visible", safari)
                    return false
                }
            }
            guard requestSafariAction("dark") else { return false }
            verifiedAppearance = "dark"
            return true
        }
        func requestSafariAction(_ action: String) -> Bool {
            guard action == "launch_safari" || action == "dark",
                  loadAppearanceSession(), let config = appearanceSession else { return false }
            // Bind the live Documents channel to the same nonce, simulator,
            // schema and readback before requesting any host action.
            let configured = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                guard let published = appearanceJSON("config") else { return false }
                return NSDictionary(dictionary: config).isEqual(to: published)
            }, object: nil)
            guard XCTWaiter.wait(for: [configured], timeout: 8) == .completed else {
                fail("The live Safari bridge must match the verified prewarm session",
                     "safari-bridge-session-mismatch", safari)
                return false
            }
            let requestID = UUID().uuidString
            let request: [String: Any] = ["schema": 1, "nonce": config["nonce"]!,
                "simulatorUDID": config["simulatorUDID"]!, "requestID": requestID, "action": action]
            // The simulator can change appearance while XCTest waits for UI
            // quiescence. Observe the atomic file replacement independently.
            let folder = appearanceFile("ack").deletingLastPathComponent()
            let fd = Darwin.open(folder.path, O_EVTONLY)
            guard fd >= 0 else {
                fail("The runner must observe its own Documents directory",
                     "safari-bridge-watch-unavailable", safari)
                return false
            }
            let changed = DispatchSemaphore(value: 0)
            let updates = DispatchSource.makeFileSystemObjectSource(
                fileDescriptor: fd, eventMask: [.write, .rename, .delete],
                queue: DispatchQueue.global(qos: .userInitiated))
            // A reply before the watch has been installed is covered by
            // the registration notification and the first read.
            updates.setRegistrationHandler { _ = changed.signal() }
            updates.setEventHandler { _ = changed.signal() }
            updates.setCancelHandler { _ = Darwin.close(fd) }
            updates.activate()
            defer { updates.cancel() }
            let started = DispatchTime.now()
            let deadline = started + .seconds(action == "launch_safari" ? 30 : 15)
            do {
                let data = try JSONSerialization.data(withJSONObject: request)
                try data.write(to: appearanceFile("request"), options: .atomic)
            } catch {
                fail("The runner must atomically request its fixed Safari action",
                     "safari-bridge-request-failed", safari)
                return false
            }
            var ack: [String: Any] = [:]
            repeat {
                if let reply = appearanceJSON("ack"), reply["requestID"] as? String == requestID {
                    ack = reply
                    break
                }
            } while changed.wait(timeout: deadline) == .success && DispatchTime.now() < deadline
            let observed = DispatchTime.now()
            let elapsedMs = (observed.uptimeNanoseconds - started.uptimeNanoseconds) / 1_000_000
            let timing = XCTAttachment(string:
                "Action=\(action) elapsedMs=\(elapsedMs) matched=\(!ack.isEmpty) withinBudget=\(observed <= deadline)")
            timing.name = "safari-bridge-\(action)-timing"
            timing.lifetime = .keepAlways
            add(timing)
            guard observed <= deadline, ack["schema"] as? Int == 1,
                  ack["nonce"] as? String == config["nonce"] as? String,
                  ack["simulatorUDID"] as? String == config["simulatorUDID"] as? String,
                  ack["action"] as? String == action, ack["status"] as? String == "applied" else {
                fail("The host must acknowledge this fresh fixed action for the same Simulator",
                     "safari-bridge-ack-invalid", safari)
                return false
            }
            if action == "launch_safari" {
                let launch = ack["launch"] as? [String: Any] ?? [:]
                guard launch["exitCode"] as? Int == 0, launch["timedOut"] as? Bool == false,
                      let pid = launch["processID"] as? Int, pid > 0 && pid <= Int(Int32.max) else {
                    fail("The public Safari launch must acknowledge an actual process identifier",
                         "safari-launch-ack-invalid", safari)
                    return false
                }
            } else {
                let readback = ack["readback"] as? [String: Any] ?? [:]
                guard readback["exitCode"] as? Int == 0, readback["timedOut"] as? Bool == false,
                      readback["appearance"] as? String == "dark" else {
                    fail("The fixed Dark action must have successful actual global CLI readback",
                         "safari-appearance-ack-invalid", safari)
                    return false
                }
            }
            return true
        }
        func finitePositive(_ frame: CGRect) -> Bool {
            frame.minX.isFinite && frame.minY.isFinite
                && frame.width.isFinite && frame.height.isFinite
                && frame.width > 0 && frame.height > 0
        }
        func captureSafariTheme(dark: Bool, anchor: XCUIElement, surface: String, companion: XCUIElement? = nil) -> Bool {
            let theme = dark ? "dark" : "light"
            var stage = "initial-decode"
            var previous: [UInt8]?
            var stable = 0
            var lastSample: [UInt8] = []
            var windowFrame = CGRect.zero
            var bounds = CGRect.zero
            var scale = CGSize.zero
            var crop = CGRect.zero
            var lastSize = CGSize.zero
            func decoded(_ screenshot: XCUIScreenshot) -> CGImage? {
                guard let source = CGImageSourceCreateWithData(screenshot.pngRepresentation as CFData, nil) else { return nil }
                return CGImageSourceCreateImageAtIndex(source, 0, nil)
            }
            func recordPixels() {
                let pixels = XCTAttachment(string:
                    "Safari surface=\(surface); theme=\(theme); stage=\(stage); cliVerifiedAppearance=\(verifiedAppearance); sourcePixels=\(lastSize); nativeWindow=\(windowFrame); controlBounds=\(bounds); scale=\(scale); cropPixels=\(crop); rgba=\(lastSample); consecutiveMatches=\(stable)")
                pixels.name = "safari-\(surface)-\(theme)-pixel-check"
                pixels.lifetime = .keepAlways
                add(pixels)
            }
            func invalidGeometry(_ message: String) -> Bool {
                recordPixels()
                fail(message, "safari-\(surface)-\(theme)-geometry-invalid", safari)
                return false
            }
            guard let initialImage = decoded(XCUIScreen.main.screenshot()) else {
                return invalidGeometry("The actual screen must decode before checking its geometry")
            }
            // Record decode success before any potentially slow AX lookup.
            lastSize = CGSize(width: CGFloat(initialImage.width), height: CGFloat(initialImage.height))
            stage = "appearance-readback"
            guard verifiedAppearance == theme else {
                return invalidGeometry("The host CLI must verify the requested global appearance before its capture")
            }
            stage = "native-window"
            guard let window = try? safari.windows.firstMatch.snapshot() else {
                return invalidGeometry("Safari must expose its actual native window")
            }
            windowFrame = window.frame
            guard finitePositive(windowFrame), windowFrame.minX == 0, windowFrame.minY == 0 else {
                return invalidGeometry("Safari's screen window must have finite positive bounds at the screen origin")
            }
            stage = "control-geometry"
            guard let control = try? anchor.snapshot(), control.isEnabled, anchor.isHittable else {
                return invalidGeometry("The actual capture control must remain visible and enabled")
            }
            if let companion {
                guard let adjacent = try? companion.snapshot(), adjacent.isEnabled, companion.isHittable,
                      finitePositive(adjacent.frame), windowFrame.contains(adjacent.frame) else {
                    return invalidGeometry("Both actual recovery actions must remain visible and enabled")
                }
            }
            // Ready UI positions stay frozen until capture. Cache each native
            // rect once; repeated Application.frame queries returned zero and
            // consumed the previous run's pixel-poll budget before sampling.
            bounds = control.frame
            guard finitePositive(bounds), windowFrame.contains(bounds) else {
                return invalidGeometry("The actual control must fit inside Safari's native window")
            }
            scale = CGSize(width: lastSize.width / windowFrame.width,
                           height: lastSize.height / windowFrame.height)
            // The profile link has 20px of popup page padding on its left.
            // Retry's left gap is inside the recovery aside's 14px padding.
            crop = CGRect(x: (bounds.minX - 8) * scale.width,
                          y: (bounds.midY - 2) * scale.height,
                          width: 4 * scale.width, height: 4 * scale.height).integral
            let imageBounds = CGRect(origin: .zero, size: lastSize)
            guard finitePositive(crop), imageBounds.contains(crop) else {
                return invalidGeometry("The actual background crop must fit the decoded screenshot")
            }
            let expectedSize = lastSize
            let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                // No remote AX queries while polling. Only fresh decoded pixels
                // determine when the requested theme has become stable.
                stage = "sample-decode"
                guard let image = decoded(XCUIScreen.main.screenshot()) else {
                    previous = nil; stable = 0
                    return false
                }
                lastSize = CGSize(width: CGFloat(image.width), height: CGFloat(image.height))
                stage = "sample-size"
                guard lastSize == expectedSize, let patch = image.cropping(to: crop) else {
                    previous = nil; stable = 0
                    return false
                }
                var sample = [UInt8](repeating: 0, count: 4)
                let drawn = sample.withUnsafeMutableBytes { bytes -> Bool in
                    guard let context = CGContext(data: bytes.baseAddress, width: 1, height: 1,
                        bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
                    else { return false }
                    context.interpolationQuality = .high
                    context.draw(patch, in: CGRect(x: 0, y: 0, width: 1, height: 1))
                    return true
                }
                stage = "sample-draw"
                guard drawn else { previous = nil; stable = 0; return false }
                lastSample = sample
                let brightness = (Int(sample[0]) + Int(sample[1]) + Int(sample[2])) / 3
                // CSS Canvas can be truly black in dark mode. Disjoint light
                // and dark ranges prove the requested appearance has changed.
                let darkRange = surface == "recovery" ? (0...90) : (15...90)
                let expectedBackground = dark ? darkRange.contains(brightness) : brightness > 210
                stage = "sample-color"
                guard sample[3] >= 250, expectedBackground else {
                    previous = nil; stable = 0
                    return false
                }
                stable = previous == sample ? stable + 1 : 1
                previous = sample
                stage = stable >= 2 ? "stable" : "sample-stability"
                return stable >= 2
            }, object: nil)
            let result = XCTWaiter.wait(for: [settled], timeout: 8)
            recordPixels()
            guard result == .completed else {
                fail("The actual \(surface) must finish changing to \(theme) before capture",
                     "safari-\(surface)-\(theme)-unsettled", safari)
                return false
            }
            evidence("safari-extension-\(surface)-\(theme)", safari)
            return true
        }
        func capturePopupFooter(theme: String) -> Bool {
            let popup = popupView()
            let navigation = safari.navigationBars[extensionName].firstMatch
            let note = "Одно разрешение для поиска и передачи запроса. Выбор сервиса находится в Doompile."
            let title = "Настроить в Doompile"
            let granted = "Общий доступ разрешён"
            let status = "Общее разрешение выдано."
            let instruction = popup.staticTexts[note].firstMatch
            let link = popup.links[title].firstMatch
            guard let window = try? safari.windows.firstMatch.snapshot() else {
                fail("The actual popup must expose its native window",
                     "safari-popup-\(theme)-footer-window-missing", safari)
                return false
            }
            let windowFrame = window.frame
            guard finitePositive(windowFrame) else {
                fail("The actual popup must have a finite positive native window",
                     "safari-popup-\(theme)-footer-window-invalid", safari)
                return false
            }
            for attempt in 0...2 {
                // A swipe may expand the native sheet. Refresh both the
                // viewport and the visible controls after every swipe.
                guard let content = pageControls(popup, text: [note, status], buttons: [granted], links: [title]),
                      let bar = try? navigation.snapshot() else { break }
                let popupFrame = content.frame
                let navigationFrame = bar.frame
                guard finitePositive(popupFrame), finitePositive(navigationFrame) else { break }
                let intersection = popupFrame.intersection(windowFrame)
                let top = max(intersection.minY, navigationFrame.maxY)
                guard finitePositive(intersection), top < intersection.maxY else { break }
                let viewport = CGRect(x: intersection.minX, y: top,
                                      width: intersection.width, height: intersection.maxY - top)
                if let line = content.only(note), let action = content.only(title), action.enabled,
                   let button = content.only(granted), !button.enabled, let message = content.only(status) {
                    let instructionFrame = line.frame
                    let linkFrame = action.frame
                    let grantFrame = button.frame
                    let statusFrame = message.frame
                    if [instructionFrame, linkFrame, grantFrame, statusFrame].allSatisfy({
                        finitePositive($0) && viewport.contains($0)
                    }) && instruction.isHittable && link.isHittable {
                        let bounds = XCTAttachment(string:
                            "Popup=\(popupFrame); nativeWindow=\(windowFrame); nativeNavigation=\(navigationFrame); visibleViewport=\(viewport); instruction=\(instructionFrame); link=\(linkFrame); grant=\(grantFrame); status=\(statusFrame); swipes=\(attempt)")
                        bounds.name = "safari-popup-\(theme)-footer-bounds"
                        bounds.lifetime = .keepAlways
                        add(bounds)
                        evidence("safari-extension-popup-\(theme)-instructions", safari)
                        return true
                    }
                }
                if attempt == 2 { break }
                // Scroll only the actual popup WebView, never its link or the
                // underlying GigaChat page. The measured content is taller
                // than the native sheet's available viewport.
                popup.swipeUp()
            }
            fail("The popup must show the granted permission, final instruction and app link",
                 "safari-popup-\(theme)-instructions-unavailable", safari)
            return false
        }
        func closeOwnedTab(beforeSearch: Bool = false) -> Bool {
            guard ownsTab else { return true }
            guard safari.state != .notRunning else {
                fail("Safari stopped before the probe's own tab cleanup could be confirmed",
                     "safari-tab-cleanup-app-stopped", safari)
                return false
            }
            if safari.state != .runningForeground { safari.activate() }
            guard dismissSafariIntroduction() else { return false }
            let done = safari.navigationBars[extensionName].buttons["Done"].firstMatch
            if done.exists && done.isHittable { done.tap() }
            let dismiss = safari.otherElements["PopoverDismissRegion"].firstMatch
            if dismiss.exists && dismiss.isHittable { dismiss.tap() }
            let overview = safari.textViews["TabOverview"].firstMatch
            for attempt in 0...1 {
                if overview.exists { break }
                guard dismissSafariIntroduction() else { return false }
                let more = moreButton()
                if more.exists && more.isHittable {
                    more.tap()
                    let allTabs = safari.collectionViews.buttons["All Tabs"].firstMatch
                    if (allTabs.exists || allTabs.waitForExistence(timeout: 2)) && allTabs.isHittable {
                        allTabs.tap()
                    }
                } else {
                    let tabs = tabsButton()
                    if tabs.exists && tabs.isHittable { tabs.tap() }
                }
                if attempt == 0 && safariIntroductionVisible() { continue }
                break
            }
            let allCards = overview.buttons.matching(NSPredicate(format:
                "identifier BEGINSWITH %@", "TabOverviewItemView?"))
            let unpinned = overview.buttons.matching(identifier: "TabOverviewItemView?IsPinned=false")
            var ownedCard: XCUIElement?
            var close: XCUIElement?
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                guard overview.exists else { return false }
                let known = unpinned.matching(NSPredicate(format: "label CONTAINS %@",
                    ownsArticle ? articleHeading : "ГигаЧат"))
                let authentication = unpinned.matching(NSPredicate(format: "label == %@", "Сбер ID"))
                let candidates: XCUIElementQuery
                if known.count == 1 {
                    candidates = known
                } else if !ownsArticle && observedSearchRedirect && allCards.count == 1
                    && unpinned.count == 1 && authentication.count == 1 {
                    // This exact auth title was observed after our own Giga
                    // redirect. A sole global card cannot belong to another
                    // retained tab; never extend this exception to ambiguity.
                    candidates = authentication
                } else { return false }
                let card = candidates.firstMatch
                let closes = card.buttons.matching(NSPredicate(format: "label == %@", "Close"))
                guard card.exists && closes.count == 1 && closes.firstMatch.isHittable else { return false }
                ownedCard = card
                close = closes.firstMatch
                return true
            }, object: nil)
            if XCTWaiter.wait(for: [ready], timeout: 3) == .completed, let ownedCard, let close {
                let previousCount = allCards.count
                let gigaAddress = NSPredicate(format:
                    "(identifier == %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@) AND value CONTAINS[c] %@",
                    "URL", "Address", "Search", "giga.chat")
                close.tap()
                let closed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                    guard !ownedCard.exists, allCards.count == previousCount - 1,
                          !safari.textFields.matching(gigaAddress).firstMatch.exists,
                          !safari.searchFields.matching(gigaAddress).firstMatch.exists else { return false }
                    guard beforeSearch else { return true }
                    // Do not attribute the previous article's address to a
                    // fresh search. Wait for tab overview to give up the field.
                    guard !overview.exists else { return false }
                    let address = addressField()
                    guard let active = try? address.snapshot(), active.isEnabled, address.isHittable else { return false }
                    return !((active.value as? String) ?? "").lowercased().contains("giga.chat")
                }, object: nil)
                if XCTWaiter.wait(for: [closed], timeout: 3) == .completed {
                    ownsTab = false
                    evidence(ownsArticle ? "safari-own-article-tab-closed" : "safari-own-search-tab-closed", safari)
                    return true
                }
            }
            fail("The probe's own Safari tab could not be confirmed closed",
                 "safari-tab-cleanup-unconfirmed", safari)
            return false
        }
        // The extension only accepts transfers for the provider actually selected
        // in Doompile. Use the same profile controls as the normal native suite.
        var profileEntry: XCUIElement { app.buttons["agentic-search-open"].firstMatch }
        var back: XCUIElement { app.buttons["agentic-search-back"].firstMatch }
        func openProviderSettings() -> Bool {
            if back.exists { return true }
            if !profileEntry.exists {
                let search = app.buttons["nav-search"].firstMatch
                guard (search.exists || search.waitForExistence(timeout: 40)) && search.isHittable
                    else { return false }
                search.press(forDuration: 0.9)
            }
            guard (profileEntry.exists || profileEntry.waitForExistence(timeout: 8)) && profileEntry.isHittable
                else { return false }
            profileEntry.tap()
            return back.exists || back.waitForExistence(timeout: 5)
        }
        func chooseProvider(restoring: Bool) -> Bool {
            guard openProviderSettings() else { return false }
            func checked(_ identifier: String) -> XCUIElement {
                // Resolve the complete radio state on the device. Fetching
                // the entire snapshot on foregrounding can take > 5 s.
                app.otherElements.matching(NSPredicate(format:
                    "identifier == %@ AND enabled == true AND (value == %@ OR value ENDSWITH %@)",
                    identifier, "checked", ", checked")).firstMatch
            }
            let systemID = "agentic-search-provider-system"
            let optionID = restoring ? systemID : "agentic-search-provider-giga"
            let option = app.otherElements[optionID].firstMatch
            if !restoring {
                // Refuse to overwrite any existing, non-default provider.
                guard checked(systemID).waitForExistence(timeout: 5) else { return false }
            }
            let list = control("agentic-search-settings")
            guard list.exists || list.waitForExistence(timeout: 5) else { return false }
            func actionable() -> Bool {
                guard let current = try? option.snapshot(), current.identifier == optionID,
                      current.isEnabled else { return false }
                return option.isHittable
            }
            var ready = actionable()
            for _ in 0..<2 where !ready {
                if restoring { list.swipeDown() } else { list.swipeUp() }
                ready = actionable()
            }
            if !ready {
                let available = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in actionable() }, object: nil)
                guard XCTWaiter.wait(for: [available], timeout: 5) == .completed else { return false }
            }
            if !restoring { restoreProvider = true }
            option.tap()
            guard checked(optionID).waitForExistence(timeout: 5) else { return false }
            if !back.exists || !back.isHittable {
                list.swipeDown()
                guard back.exists && back.isHittable else { return false }
            }
            back.tap()
            let title = restoring ? "Как в Safari" : "GigaChat"
            // A full remote snapshot after Back could time out even when the
            // profile already showed the new selection. Check both on-device.
            let saved = app.buttons.matching(NSPredicate(format:
                "identifier == %@ AND label == %@ AND enabled == true",
                "agentic-search-open", extensionName + ", " + title)).firstMatch
            guard saved.waitForExistence(timeout: 5) else { return false }
            evidence(restoring ? "safari-provider-restored" : "safari-provider-giga", app)
            return true
        }
        defer {
            // Both the real search and stable article own separate disposable
            // tabs. Closing each removes that tab's pending sessionStorage.
            _ = closeOwnedTab()
            if restoreProvider {
                app.activate()
                if !chooseProvider(restoring: true) {
                    fail("The isolated profile must return to the original Safari provider",
                         "safari-provider-restore-failed", app)
                }
            }
            if hostLaunched { app.terminate() }
            // The host restores global appearance outside the XCTest budget.
            if let message = failure { XCTFail(message) }
        }
        func stableSettingsRow(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
            // Settings replaces rows while loading and transitioning. A label
            // can still resolve when its activation point has become invalid.
            var previous = CGRect.zero
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                guard element.exists, let current = try? element.snapshot(),
                      current.isEnabled, finitePositive(current.frame) else {
                    previous = .zero
                    return false
                }
                defer { previous = current.frame }
                return previous == current.frame && element.isHittable
            }, object: nil)
            return XCTWaiter.wait(for: [ready], timeout: timeout) == .completed
        }
        func allow(_ permission: XCUIElement) -> Bool {
            permission.tap()
            let allow = settings.staticTexts.matching(NSPredicate(format: "label == %@", "Allow")).firstMatch
            guard stableSettingsRow(allow, timeout: 5) else {
                fail("Safari must expose the requested website's Allow choice",
                     "safari-permission-allow-missing", settings)
                return false
            }
            allow.tap()
            // Some Settings versions return automatically after selecting Allow.
            // Tap Back only when the extension detail's switch is still absent.
            if !settings.switches.firstMatch.exists {
                let back = settings.navigationBars.buttons.firstMatch
                guard back.exists && back.isHittable else {
                    fail("Website permission settings must return to the extension detail",
                         "safari-permission-return-missing", settings)
                    return false
                }
                back.tap()
            }
            let detailSwitch = settings.switches["Allow Extension"].firstMatch
            guard detailSwitch.exists || detailSwitch.waitForExistence(timeout: 5) else {
                fail("The extension detail must remain available after granting website access",
                     "safari-permission-detail-missing", settings)
                return false
            }
            return true
        }
        func reveal(_ element: XCUIElement, _ name: String, swipes: Int, budget: TimeInterval) -> Bool {
            let deadline = Date().addingTimeInterval(budget)
            for attempt in 0...swipes {
                if element.exists && element.isHittable { return true }
                if attempt == swipes || Date() >= deadline { break }
                // Settings virtualizes rows; Apps was absent from the initial
                // captured AX viewport. Its visible CollectionView reports
                // isHittable=false, so derive the gesture from actual bounds.
                // Use a single native hierarchy for the list and both bars.
                // Repeated remote frame reads consumed time and mixed
                // positions from successive Settings transitions.
                guard let screen = try? settings.snapshot(), finitePositive(screen.frame) else {
                    fail("Settings must expose its actual screen bounds", "safari-settings-screen-missing", settings)
                    return false
                }
                let application = screen.frame
                var stack = screen.children
                var listFrame = CGRect.null
                var area: CGFloat = 0
                var navigation: [CGRect] = []
                var toolbars: [CGRect] = []
                while let item = stack.popLast() {
                    stack.append(contentsOf: item.children)
                    let frame = item.frame
                    guard finitePositive(frame), frame.intersects(application) else { continue }
                    switch item.elementType {
                    case .collectionView, .table:
                        let visible = frame.intersection(application)
                        if visible.width * visible.height > area {
                            listFrame = frame
                            area = visible.width * visible.height
                        }
                    case .navigationBar: navigation.append(frame)
                    case .toolbar: toolbars.append(frame)
                    default: break
                    }
                }
                guard finitePositive(listFrame) else {
                    fail("Settings must expose a scrollable list for \(name)",
                         "safari-settings-list-missing", settings)
                    return false
                }
                let clipped = listFrame.intersection(application)
                var top = clipped.minY
                var bottom = clipped.maxY
                for bar in navigation where bar.intersects(clipped) { top = max(top, bar.maxY) }
                for bar in toolbars where bar.intersects(clipped) { bottom = min(bottom, bar.minY) }
                let visible = CGRect(x: clipped.minX, y: top, width: clipped.width, height: bottom - top)
                // The initial toolbar may appear one snapshot late. Stay in
                // the list's interior even before it exposes its native frame.
                let start = CGPoint(x: visible.midX, y: min(bottom - 40, top + visible.height * 0.82))
                let end = CGPoint(x: visible.midX, y: top + 40)
                let bounds = XCTAttachment(string:
                    "Settings row=\(name); drag=\(attempt + 1); app=\(application); list=\(listFrame); visible=\(visible); from=\(start); to=\(end)")
                bounds.name = "safari-settings-scroll-\(name.lowercased())-\(attempt + 1)"
                bounds.lifetime = .keepAlways
                add(bounds)
                guard !visible.isNull, !visible.isEmpty, visible.width >= 80, visible.height > 120,
                      start.x.isFinite, start.y.isFinite, end.x.isFinite, end.y.isFinite,
                      application.minX.isFinite, application.minY.isFinite,
                      visible.contains(start), visible.contains(end), start.y > end.y else {
                    fail("Settings must expose valid unobscured gesture bounds for \(name)",
                         "safari-settings-scroll-bounds-invalid", settings)
                    return false
                }
                let origin = settings.coordinate(withNormalizedOffset: .zero)
                let from = origin.withOffset(CGVector(dx: start.x - application.minX, dy: start.y - application.minY))
                let to = origin.withOffset(CGVector(dx: end.x - application.minX, dy: end.y - application.minY))
                from.press(forDuration: 0.1, thenDragTo: to)
            }
            fail("Settings must reveal \(name) through its own list",
                 "safari-settings-\(name.lowercased())-missing", settings)
            return false
        }
        // Bind the one-use session before bringing up the isolated review
        // profile, navigating to Settings or touching any provider or grant.
        guard let simulator = ProcessInfo.processInfo.environment["SIMULATOR_UDID"],
              UUID(uuidString: simulator) != nil else {
            XCTFail("The Safari preview requires a disposable Simulator")
            return
        }
        guard loadAppearanceSession() else { return }
        guard let session = appearanceSession,
              let prewarmMs = session["prewarmElapsedMs"] as? Int, (0..<60_000).contains(prewarmMs) else {
            XCTFail("Safari requires the time charged to this Simulator's verified prewarm")
            return
        }
        let receipt = appearanceFile("permissions")
        if stage == .permissions {
            func withinSetupBudget() -> Bool {
                guard Date().timeIntervalSince(startedAt) <= executionTimeAllowance else {
                    fail("Settings exceeded the XCTest time allowance", "safari-setup-timeout", settings)
                    return false
                }
                return true
            }
            // Only the Settings UI can issue the grant. Visit its real list
            // once, before the interactions in Doompile and Safari.
            guard withinSetupBudget() else { return }
            guard !FileManager.default.fileExists(atPath: receipt.path) else {
                XCTFail("The disposable Simulator must start without a previous grant receipt")
                return
            }
            settings.activate()
            guard settings.wait(for: .runningForeground, timeout: 10) else {
                fail("System Settings must reach the foreground",
                     "safari-settings-foreground-missing", settings)
                return
            }
            // The status (On/Off) is part of the button's label. Resolve
            // the installed extension itself, not the replaceable text node.
            let extensionRow = settings.buttons.matching(NSPredicate(format:
                "identifier == %@ AND (label == %@ OR label BEGINSWITH %@)",
                "app.doompile.safari", extensionName, extensionName + ", ")).firstMatch
            let enabled = settings.switches["Allow Extension"].firstMatch
            func correctDetail() -> Bool {
                settings.navigationBars[extensionName].exists && row("Doompile").exists && enabled.exists
            }
            if !extensionRow.exists && !settings.navigationBars[extensionName].exists {
                let settingsList = settings.collectionViews.firstMatch
                guard settingsList.exists || settingsList.waitForExistence(timeout: 10) else {
                    fail("Settings must expose its list", "safari-settings-unavailable", settings)
                    return
                }
                let appsButton = settings.buttons.matching(NSPredicate(format:
                    "identifier == %@ OR label == %@", "com.apple.settings.apps", "Apps")).firstMatch
                let apps = appsButton.exists ? appsButton : settings.cells.staticTexts["Apps"].firstMatch
                guard reveal(apps, "Apps", swipes: 5, budget: 18) else { return }
                apps.tap()
                let safariButton = settings.buttons.matching(NSPredicate(format:
                    "identifier == %@ OR label == %@", "com.apple.mobilesafari", "Safari")).firstMatch
                let safariSettings = safariButton.exists ? safariButton : settings.cells.staticTexts["Safari"].firstMatch
                guard reveal(safariSettings, "Safari", swipes: 8, budget: 25) else { return }
                safariSettings.tap()
                guard reveal(row("Extensions"), "Extensions", swipes: 5, budget: 15) else { return }
                row("Extensions").tap()
            }
            let direct = settings.navigationBars[extensionName].exists
            if !direct {
                guard stableSettingsRow(extensionRow, timeout: 15) else {
                    fail("Safari Settings must expose the installed extension button", "safari-extension-missing", settings)
                    return
                }
            }
            evidence("safari-extension-listed", settings)
            if !direct { extensionRow.tap() }
            let detail = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in correctDetail() }, object: nil)
            guard XCTWaiter.wait(for: [detail], timeout: 10) == .completed else {
                fail("Verify the host and extension before enabling its switch", "safari-extension-detail", settings)
                return
            }
            let alreadyEnabled = enabled.value as? String == "1"
                || (enabled.value as? NSNumber)?.boolValue == true
            guard withinSetupBudget() else { return }
            if !alreadyEnabled {
                // Settings exposes the full row and its nested UISwitch as two
                // switches. The row's center missed the actual control at x305–368
                // in the captured hierarchy; tap the nested control itself.
                let actualSwitch = enabled.switches.firstMatch
                (actualSwitch.exists ? actualSwitch : enabled).tap()
            }
            let extensionEnabled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                enabled.exists && (enabled.value as? String == "1"
                    || (enabled.value as? NSNumber)?.boolValue == true)
            }, object: nil)
            guard XCTWaiter.wait(for: [extensionEnabled], timeout: 5) == .completed else {
                fail("Safari's actual extension switch must become enabled before granting websites",
                     "safari-extension-not-enabled", settings)
                return
            }
            // Current Agentic Search requests one <all_urls> grant. Fresh Settings
            // has no per-domain entry until the user separately changes a site.
            let websites = settings.staticTexts.matching(NSPredicate(format:
                "label IN %@", ["Other Websites", "All Websites"])).firstMatch
            guard reveal(websites, "website-permission", swipes: 3, budget: 10), withinSetupBudget(), allow(websites) else { return }
            // The granted value must be back on the extension detail,
            // not merely the Allow choice on the preceding page.
            let granted = settings.descendants(matching: .any).matching(NSPredicate(
                format: "label == %@ OR value == %@ OR label IN %@",
                "Allow", "Allow", ["All Websites, Allow", "Other Websites, Allow"])).firstMatch
            guard correctDetail(), websites.exists, granted.exists || granted.waitForExistence(timeout: 3) else {
                fail("Settings must display Allow on the website permission row",
                     "safari-website-grant-unconfirmed", settings)
                return
            }
            evidence("safari-extension-enabled", settings)
            guard withinSetupBudget() else { return }
            do {
                let proof = try JSONSerialization.data(withJSONObject: session)
                try proof.write(to: receipt, options: .atomic)
            } catch {
                fail("The verified permission setup must reach the same Safari probe",
                     "safari-permission-receipt-failed", settings)
            }
            return
        }
        // Never start from a skipped Settings case or another installation.
        // The host checks this same receipt on both live requests.
        guard let granted = appearanceJSON("permissions"),
              NSDictionary(dictionary: session).isEqual(to: granted) else {
            XCTFail("Safari needs this session's completed Settings preview")
            return
        }
        hostLaunched = true
        app.launchArguments = ["--doompile-review", "--doompile-light", "--doompile-reset"]
        app.launch()
        guard chooseProvider(restoring: false) else {
            fail("A fresh review profile must select GigaChat before either Safari probe",
                 "safari-provider-selection-failed", app)
            return
        }
        guard openProviderSettings() else {
            fail("The review profile must provide its Safari settings", "safari-profile-missing", app)
            return
        }
        // Record the system route separately. The verified manual Settings
        // flow above is required even if this OS cannot open a direct link.
        let permissions = app.buttons["agentic-search-permissions"].firstMatch
        let attempted = permissions.exists && permissions.isHittable
        if #available(iOS 26.2, *), !attempted {
            fail("The profile must expose its supported Safari settings command",
                 "safari-settings-command-unavailable", app)
            return
        }
        if attempted { permissions.tap() }
        let openedByApp = attempted && settings.wait(for: .runningForeground, timeout: 5)
        let direct = openedByApp && settings.navigationBars[extensionName].exists
            && row("Doompile").exists && settings.switches["Allow Extension"].exists
        let route = XCTAttachment(string:
            "System Settings foreground verified. Profile command: \(attempted). Opened by app: \(openedByApp). Extension detail direct: \(direct).")
        route.name = "safari-settings-navigation"
        route.lifetime = .keepAlways
        add(route)
        let token = "doompile-safari-probe-" + UUID().uuidString.lowercased()
        guard prepareSafariNavigation() else { return }
        ownsTab = true
        if recovery {
            let started = Date()
            // This genuine GigaChat article is outside the home form route.
            // The production content script cannot submit here and shows its
            // own timeout recovery after 20s; no mock DOM or forced timer.
            safari.open(URL(string:
                "https://giga.chat/blog/en/posts/gigachat-3-5-reasoning#doompile-search=" + token)!)
            guard dismissSafariIntroduction() else { return }
            let article = safari.webViews.firstMatch
            let timeoutText = "Не удалось передать запрос. Войдите в ГигаЧат и нажмите «Повторить»."
            let readText = "Не удалось получить запрос из расширения. Нажмите «Повторить»."
            let retry = article.buttons["Повторить"].firstMatch
            let cancel = article.buttons["Отменить"].firstMatch
            let until = Date().addingTimeInterval(40)
            func recoveryControls() -> PageControls? {
                pageControls(article, text: [articleHeading, timeoutText, readText],
                             buttons: ["Повторить", "Отменить"])
            }
            func currentWarning() -> String? {
                guard let state = recoveryControls(), state.matches[articleHeading] != nil,
                      state.only("Повторить")?.enabled == true, state.only("Отменить")?.enabled == true,
                      (state.matches[readText]?.count ?? 0) + (state.matches[timeoutText]?.count ?? 0) == 1
                else { return nil }
                return state.only(readText) != nil ? readText : timeoutText
            }
            var warning: String?
            guard awaitSafariPage(until: until, ready: {
                warning = currentWarning()
                return warning != nil
            }) else {
                if failure == nil {
                    fail("The isolated article must report a recovery state", "safari-recovery-missing", safari)
                }
                return
            }
            let retried = warning == readText
            if retried {
                // Retry only before an ID exists. A retry of the form timeout
                // would actually navigate to the chat. Scope the tap to the
                // failed read as well as checking a fresh, exclusive status.
                let readRetry = safari.webViews.containing(.staticText, identifier: readText)
                    .buttons["Повторить"].firstMatch
                guard readRetry.isHittable && cancel.isHittable && currentWarning() == readText else {
                    fail("The failed read must belong to this article", "safari-read-retry-unavailable", safari)
                    return
                }
                evidence("safari-read-before-id", safari)
                readRetry.tap()
                guard awaitSafariPage(until: until, ready: { currentWarning() == timeoutText }) else {
                    if failure == nil {
                        fail("The genuine article must expose the extension's actual timeout recovery",
                             currentWarning() == readText ? "safari-read-unavailable" : "safari-recovery-timeout-missing",
                             safari)
                    }
                    return
                }
            }
            guard currentWarning() == timeoutText && retry.isHittable && cancel.isHittable else {
                fail("The real article must expose both timeout recovery actions",
                     "safari-recovery-actions-missing", safari)
                return
            }
            guard dismissSafariIntroduction() else { return }
            let observed = XCTAttachment(string: String(format:
                "Article timeout observed after %.2fs, retried pre-ID read=%d. No form submission requested.",
                Date().timeIntervalSince(started), retried ? 1 : 0))
            observed.name = "safari-recovery-observation"
            observed.lifetime = .keepAlways
            add(observed)
            guard captureSafariTheme(dark: false, anchor: retry, surface: "recovery", companion: cancel) else { return }
            guard currentWarning() == timeoutText && retry.isHittable && cancel.isHittable else {
                fail("Both real recovery actions must remain visible through the light capture",
                     "safari-recovery-light-controls-missing", safari)
                return
            }
            guard requestSafariDarkAppearance(dismissPopup: false) else { return }
            guard captureSafariTheme(dark: true, anchor: retry, surface: "recovery", companion: cancel) else { return }
            guard currentWarning() == timeoutText && retry.isHittable && cancel.isHittable else {
                fail("Both real recovery actions must remain visible through the dark capture",
                     "safari-recovery-dark-controls-missing", safari)
                return
            }
            cancel.tap()
            let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                guard let state = recoveryControls(), state.matches[articleHeading] != nil else { return false }
                return ["Повторить", "Отменить", timeoutText, readText].allSatisfy { state.matches[$0] == nil }
            }, object: nil)
            guard XCTWaiter.wait(for: [dismissed], timeout: 5) == .completed else {
                fail("Cancel must remove the actual timeout recovery controls",
                     "safari-recovery-cancel-failed", safari)
                return
            }
            evidence("safari-recovery-cancelled", safari)
            return
        }
        // Review the stable public article before any authentication
        // redirects. It must load fully enough to expose its own heading.
        // Safari's compact address accessibility value prefixes a host
        // with U+200E. Strip only that formatting mark. Do not accept
        // a matching substring in an unrelated hostname or query.
        func isGigaAddress(_ display: String) -> Bool {
            let value = display.hasPrefix("\u{200E}") ? String(display.dropFirst()) : display
            let url = value.contains("://") ? value : "https://" + value
            guard let address = URLComponents(string: url),
                  address.scheme?.lowercased() == "https",
                  address.user == nil, address.password == nil, address.port == nil
            else { return false }
            return address.host?.lowercased() == "giga.chat"
        }
        func onGigaChat() -> Bool {
            // While Reader Available replaces the URL, both types of
            // address field can be absent. Yield to the same deadline
            // instead of letting snapshot retry through the first-use tip.
            let field = addressField()
            guard field.exists, let current = try? field.snapshot(),
                  let value = current.value as? String else { return false }
            return isGigaAddress(value)
        }
        guard isGigaAddress("\u{200E}giga.chat"), isGigaAddress("https://giga.chat/blog"),
              !isGigaAddress("giga.chat.invalid"), !isGigaAddress("example.invalid/?q=giga.chat") else {
            fail("Safari's displayed hostname must match the exact destination", "safari-url-check-failed", safari)
            return
        }
        safari.open(URL(string: "https://giga.chat/blog/en/posts/gigachat-3-5-reasoning")!)
        let article = safari.webViews.firstMatch
        // The only article control needed here is its exact heading.
        // Exporting an entire page snapshot can cover the interval for
        // which the address is visible before Safari's reader hint.
        let heading = article.staticTexts.matching(NSPredicate(format: "label == %@", articleHeading)).firstMatch
        guard awaitSafariPage(until: Date().addingTimeInterval(20), ready: {
            heading.exists && finitePositive(article.frame) && onGigaChat()
        }) else {
            if failure == nil {
                fail("The genuine stable article must load before reviewing Safari's popup",
                     "safari-popup-article-missing", safari)
            }
            return
        }
        guard dismissSafariIntroduction() else { return }
        evidence("safari-popup-article-fixture", safari)
        guard let settingsLink = openSearchPopup() else { return }
        guard captureSafariTheme(dark: false, anchor: settingsLink, surface: "popup") else { return }
        guard capturePopupFooter(theme: "light") else { return }
        guard requestSafariDarkAppearance(dismissPopup: true) else { return }
        guard let darkLink = openSearchPopup() else { return }
        guard captureSafariTheme(dark: true, anchor: darkLink, surface: "popup") else { return }
        guard capturePopupFooter(theme: "dark") else { return }
        guard closeOwnedTab(beforeSearch: true) else { return }
        ownsArticle = false
        ownsTab = true
        let started = Date()
        safari.open(URL(string: "https://www.google.com/search?q=" + token)!)
        // The address is the actual Safari location, independent of GigaChat's
        // authentication state or external response latency.
        let redirected = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            onGigaChat()
        }, object: nil)
        let result = XCTWaiter.wait(for: [redirected], timeout: 35)
        evidence("safari-giga-redirect", safari)
        guard result == .completed else {
            fail("Safari must redirect the search navigation to giga.chat", "safari-giga-redirect-failed", safari)
            return
        }
        let timing = XCTAttachment(string: String(format:
            "Search navigation to observed giga.chat address: %.2fs; includes navigation, UI automation and network. No sub-millisecond claim.",
            Date().timeIntervalSince(started)))
        timing.name = "safari-redirect-observation"
        timing.lifetime = .keepAlways
        add(timing)
        observedSearchRedirect = true
        guard closeOwnedTab() else { return }
    }
#endif

    private func document() -> XCUIElement {
        app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", "Текст заметки")).firstMatch
    }

    private func command(_ label: String) -> XCUIElement {
        app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func require(_ element: XCUIElement, _ description: String,
                         timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) {
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            element.exists && element.isEnabled && element.isHittable
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: timeout), .completed,
                       "Preview did not expose \(description)", file: file, line: line)
        XCTAssertFalse(control("redbox-error").exists, "React Native reported an error", file: file, line: line)
    }

    @discardableResult
    private func requireDocument(_ description: String,
                                 file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        let field = document()
        require(field, description, timeout: 45, file: file, line: line)
        return field
    }

    private func launch(dark: Bool, reset: Bool = false, awaitDailyEditor: Bool = true, calendar: Bool = false) {
        if calendar {
            app.launchEnvironment["DOOMPILE_REVIEW_STORAGE_KEY"] =
                "doompile:v2:https://preview.invalid:calendar:" + UUID().uuidString.lowercased()
            app.launchEnvironment["DOOMPILE_REVIEW_CALENDAR_EVENT"] = "Планёрка"
        }
        app.launchArguments = ["--doompile-review", dark ? "--doompile-dark" : "--doompile-light"]
        if reset { app.launchArguments.append("--doompile-reset") }
        app.launch()
        // The first usable AX tree in 49058050338 arrived ~35 s after
        // launch() returned on a cold Simulator. Keep the overall budget.
#if os(iOS)
        require(app.buttons["nav-daily"], "Daily navigation", timeout: 40)
#else
        require(control("nav-daily"), "Daily navigation")
#endif
        if awaitDailyEditor {
#if os(iOS)
            // Same recovery allowance as the initial document in NotesTests.
            require(document(), "the bundled daily editor", timeout: 60)
#else
            requireDocument("the bundled daily editor")
#endif
        }
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

#if os(macOS)
    // The hosted macOS image presents TCC in UserNotificationCenter.
    // Only the foreground dialog asking for Doompile microphone access is
    // relevant. Never inspect unrelated applications or their window titles.
    private func macMicrophoneButton() -> XCUIElement? {
        let owner = "com.apple.UserNotificationCenter"
        guard !NSRunningApplication.runningApplications(withBundleIdentifier: owner).isEmpty else { return nil }
        let proxy = XCUIApplication(bundleIdentifier: owner)
        guard proxy.state != .notRunning else { return nil }
        for dialog in proxy.dialogs.allElementsBoundByIndex {
            guard dialog.exists, dialog.frame.intersects(app.windows.firstMatch.frame) else { continue }
            let text = ([dialog.label] + dialog.staticTexts.allElementsBoundByIndex.flatMap {
                [$0.label, $0.value as? String ?? ""]
            }).joined(separator: "\n")
            guard text.localizedCaseInsensitiveContains("Doompile"),
                  text.localizedCaseInsensitiveContains("microphone") || text.localizedCaseInsensitiveContains("микрофон") else { continue }
            let allowed = dialog.buttons.matching(NSPredicate(
                format: "label == %@ OR label == %@ OR title == %@ OR title == %@",
                "Allow", "Разрешить", "Allow", "Разрешить"))
            guard allowed.count == 1 else { continue }
            let allow = allowed.firstMatch
            if allow.isEnabled && allow.isHittable { return allow }
        }
        return nil
    }
#endif

    private func enter(_ text: String, in field: XCUIElement) {
#if os(macOS)
        // Exercise the app's real Paste command. XCTest's macOS Unicode Hex
        // Input can substitute Cyrillic when typing into WKWebView directly.
        NSPasteboard.general.clearContents()
        XCTAssertTrue(NSPasteboard.general.setString(text, forType: .string))
        app.typeKey("v", modifierFlags: .command)
#else
        dismissKeyboardIntroduction()
        field.typeText(text)
#endif
    }

#if os(iOS)
    private func assertNativeDraftValue(_ identifier: String, equals expected: String, _ description: String,
                                        in input: XCUIElement? = nil,
                                        file: StaticString = #filePath, line: UInt = #line) {
        // Use the same typed field and atomic AX read as the bundled tests.
        let field = input ?? (identifier == "daily-task-input" ? app.textFields[identifier] : control(identifier))
        var lastValue = "<not sampled>"
        var lastPlaceholder = "<not sampled>"
        let exact = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            // UIKit and AX can finish applying the stream after XCTest reports idle.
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
        // In 50974348612 the focused field received the complete value
        // about ten seconds after typeText returned on a cold Simulator.
        let result = XCTWaiter.wait(for: [exact], timeout: identifier == "daily-task-input" ? 18 : 8)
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
                       "\(description); expected=\(String(reflecting: expected)), last value=\(lastValue), placeholder=\(lastPlaceholder)",
                       file: file, line: line)
    }

    private func dismissKeyboardIntroduction() {
        let introduction = app.staticTexts.matching(NSPredicate(
            format: "label CONTAINS[c] %@ OR (label CONTAINS[c] %@ AND label CONTAINS[c] %@)",
            "Speed up your typing", "пальцем", "букв"
        )).firstMatch
        // A cold system keyboard can expose its introduction after the input.
        let timeout: TimeInterval = keyboardIntroductionProbed ? 1 : 8
        keyboardIntroductionProbed = true
        guard introduction.waitForExistence(timeout: timeout) else { return }
        let proceed = app.buttons.matching(NSPredicate(
            format: "label == %@ OR label == %@", "Continue", "Продолжить"
        )).firstMatch
        require(proceed, "the keyboard introduction Continue button")
        proceed.tap()
        func dismissed(within seconds: TimeInterval) -> Bool {
            let gone = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !introduction.exists }, object: nil)
            return XCTWaiter.wait(for: [gone], timeout: seconds) == .completed
        }
        // A fresh system keyboard can highlight Continue on the first tap
        // but keep the same QuickPath prompt over the keys.
        if dismissed(within: 3) { return }
        if introduction.exists && proceed.exists && proceed.isHittable { proceed.tap() }
        XCTAssertTrue(dismissed(within: 5), "QuickPath must close before typing")
    }
#endif

    private func normalized(_ text: String) -> String {
        text.components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }.joined(separator: " ")
    }

    private func assertDocument(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
        let field = requireDocument("the note document", file: file, line: line)
        assertDocumentValue(text, in: field, file: file, line: line)
    }

    private func assertDocumentValue(_ text: String, in field: XCUIElement, taskLabel: String? = nil,
                                     file: StaticString = #filePath, line: UInt = #line) {
        let exact = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard let value = field.value as? String else { return false }
            // WKWebView can add a separate line with the checkbox's AX
            // label. Remove only that exact label and compare all body text.
            let body = value.components(separatedBy: .newlines).filter { line in
                guard let taskLabel else { return true }
                return line.replacingOccurrences(of: "\u{FFFC}", with: "").trimmingCharacters(in: .whitespaces) != "Выполнено: \(taskLabel)"
            }.joined(separator: "\n")
            return self.normalized(body) == self.normalized(text)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [exact], timeout: 8), .completed,
                       "Expected preview document: \(text); actual: \(String(describing: field.value))",
                       file: file, line: line)
    }

    private func waitForSaved() {
        let saved = app.descendants(matching: .any).matching(NSPredicate(
            format: "(identifier == %@ OR identifier == %@) AND (label CONTAINS %@ OR value CONTAINS %@)",
            "save-status", "document-save-status", "Сохранено", "Сохранено")).firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 8), "The preview note must be saved before relaunch")
    }

    @discardableResult
    private func waitForRecordingIdle(acceptMicrophonePrompt: Bool = false,
                                      file: StaticString = #filePath, line: UInt = #line) -> Bool {
        var approved: XCUIElement?
        let idle = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let microphone = self.control("record-microphone")
            guard microphone.exists else { return false }
            let status = microphone.value as? String
#if os(macOS)
            if acceptMicrophonePrompt && approved == nil && status == "Запускается микрофон",
               let button = self.macMicrophoneButton() {
                let screen = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
                screen.name = "preview-mac-microphone-system-screen"
                screen.lifetime = .keepAlways
                self.add(screen)
                approved = button
                button.click()
                return false
            }
            if approved?.exists == true { return false }
#endif
            return microphone.isEnabled && status == "Готов к записи" &&
                !self.control("voice-recording-state").exists &&
                !self.control("meeting-recording-bar").exists
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [idle], timeout: 15), .completed,
                       "The real audio session must settle before the next gesture", file: file, line: line)
        XCTAssertFalse(control("retry-recording").exists || control("recording-start-error").exists,
                       "Native microphone/recording failed; inspect the failure screenshot and accessibility tree", file: file, line: line)
        return approved != nil
    }

    private func enableInterruptedMeetingFixture() {
        guard let owner = app.launchEnvironment["DOOMPILE_REVIEW_STORAGE_KEY"]?.split(separator: ":").last,
              UUID(uuidString: String(owner)) != nil else {
            XCTFail("A saved-state fixture requires this case's isolated UUID review account")
            return
        }
        app.launchEnvironment["DOOMPILE_REVIEW_STORAGE_KEY"] =
            "doompile:v2:https://preview.invalid:interrupted-fixture:\(owner)"
    }

    private func captureSavedInterruptedMeeting() {
        // A Debug-export-gated saved-state fixture is added on non-reset review
        // launch only. It is rendered by the real repository and editor, with
        // no simulated OS interruption, audio file or injected editor script.
        resetWorkspaceAfterTest = true
#if os(macOS)
        require(control("nav-notes"), "Notes before opening the isolated saved-state fixture")
        control("nav-notes").tap()
#else
        require(control("back-to-notes"), "returning from the editor before opening the saved-state fixture")
        control("back-to-notes").tap()
#endif
        let fixtureTitle = "Проверка прерванной встречи"
        let fixtureBody = "Доступная часть протокола."
        let statusText = "Запись прервана · сохранена доступная часть"
        let fixtureNote = app.buttons.matching(NSPredicate(format: "label == %@", fixtureTitle)).firstMatch
        require(fixtureNote, "the persisted interrupted-state fixture in the real Notes tree")
        fixtureNote.tap()
        requireDocument("the saved interrupted-state fixture editor")
#if os(iOS)
        require(command("Скрыть клавиатуру"), "the editor keyboard-dismiss control")
        command("Скрыть клавиатуру").tap()
#else
        require(control("note-attach"), "the document attachment command")
        XCTAssertFalse(command("Скрыть клавиатуру").exists)
#endif
        let meetingTitle = app.webViews.descendants(matching: .any).matching(NSPredicate(
            format: "label == %@ AND value == %@", "Название встречи", fixtureTitle)).firstMatch
        require(meetingTitle, "the saved fixture's real Meeting title")
        let notes = command("Заметки встречи")
        require(notes, "the saved fixture's real Meeting body")
        XCTAssertEqual(normalized(notes.value as? String ?? ""), fixtureBody,
                       "The fixture text must be inside the real Meeting body")
        let status = app.webViews.descendants(matching: .any).matching(NSPredicate(
            format: "label == %@ OR value == %@", statusText, statusText)).firstMatch
        require(status, "the accurate interrupted-recording copy in the saved Meeting")
        let fixture = XCTAttachment(string: "The real repository/editor rendered an isolated saved Meeting JSON fixture, guarded by the Debug-only resetReviewRecordings export. No audioId/file or OS interruption was simulated. Initial/teardown reset launches stay empty; only non-reset review launch seeds the missing fixture.")
        fixture.name = "preview-interrupted-saved-fixture-provenance"
        fixture.lifetime = .keepAlways
        add(fixture)
        capture("preview-interrupted-meeting-saved-dark")
    }

#if os(iOS)
    // The first keyboard tip changes WK's viewport. Recompute the safe
    // rectangle and find the actual paragraph above both bottom panels.
    @discardableResult
    private func focusMeetingBody(_ name: String) -> CGRect {
        let web = app.webViews.firstMatch
        for _ in 0..<6 {
            dismissKeyboardIntroduction()
            let body = command("Заметки встречи")
            let paragraph = body.descendants(matching: .other).firstMatch
            let viewport = web.frame.intersection(app.frame)
            let toolbarTop = command("Добавить блок").frame.minY - 12
            let visible = CGRect(x: viewport.minX + 8, y: viewport.minY + 8,
                                 width: viewport.width - 16,
                                 height: min(viewport.maxY, toolbarTop) - viewport.minY - 8)
            XCTAssertGreaterThan(visible.height, 44, "The actual WK viewport must contain a scroll gesture")
            if paragraph.exists && !paragraph.frame.isEmpty && visible.contains(paragraph.frame) {
                let box = paragraph.frame
                paragraph.coordinate(withNormalizedOffset: .zero)
                    .withOffset(CGVector(dx: max(1, box.width - 6), dy: box.height / 2)).tap()
                let bounds = XCTAttachment(string: "viewport=\(viewport); usable=\(visible); paragraph=\(box); outer=\(document().frame)")
                bounds.name = "preview-meeting-\(name)-bounds"
                bounds.lifetime = .keepAlways
                add(bounds)
                return box
            }
            let start = app.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: visible.maxX - 8, dy: visible.midY))
            let delta: CGFloat = paragraph.frame.midY > visible.midY ? -80 : 80
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: delta)),
                        withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        XCTFail("The actual meeting paragraph must be visible above the sticky toolbar")
        return .zero
    }
#endif

    func testMeetingRecordingPreview() throws {
        // One independent case on each surface. Real AVAudioRecorder is required:
        // denied permission or missing Simulator hardware must fail, never fake a pass.
#if os(iOS)
        // Cold iOS reached the dark relaunch at 179s with real recording, a
        // background round trip and first keyboard setup. Still exercise the
        // complete pause/resume/end/replay sequence and same-owner cleanup.
        executionTimeAllowance = 300
#else
        executionTimeAllowance = 180
#endif
#if os(iOS)
        if let owner = ProcessInfo.processInfo.environment["DOOMPILE_PREVIEW_AUDIO_OWNER"] {
            guard UUID(uuidString: owner) != nil else { return XCTFail("Invalid isolated preview account") }
            app.launchEnvironment["DOOMPILE_REVIEW_STORAGE_KEY"] = "doompile:v2:https://preview.invalid:\(owner)"
        }
#endif
        enableInterruptedMeetingFixture()
        do {
            let fixture = try XCTUnwrap(Bundle(for: PreviewTests.self).url(forResource: "browser-compat", withExtension: "mp4"),
                                        "The preview runner must contain the actual browser MediaRecorder fixture")
            // NativeAudioStore persists every audio asset as .m4a. Decode the
            // real browser bytes under that extension, just like a download.
            let local = FileManager.default.temporaryDirectory.appendingPathComponent("preview-browser-\(UUID().uuidString).m4a")
            try FileManager.default.copyItem(at: fixture, to: local)
            defer { try? FileManager.default.removeItem(at: local) }
            // Exercise the production playback backend. Readiness alone is
            // insufficient: the real local fixture must advance while playing.
#if os(iOS)
            let probeSession = AVAudioSession.sharedInstance()
            try probeSession.setCategory(.playback)
            try probeSession.setActive(true)
            defer { try? probeSession.setActive(false) }
#endif
            let asset = AVURLAsset(url: local, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
            let loaded = expectation(description: "Load the real browser recording with AVURLAsset")
            var assetDuration = Double.nan
            var assetPlayable = false
            var assetError = "none"
            Task {
                do {
                    assetDuration = CMTimeGetSeconds(try await asset.load(.duration))
                    assetPlayable = try await asset.load(.isPlayable)
                } catch {
                    assetError = error.localizedDescription
                }
                loaded.fulfill()
            }
            let loadedResult = XCTWaiter.wait(for: [loaded], timeout: 15)
            let playerItem = AVPlayerItem(asset: asset)
            let player = AVPlayer(playerItem: playerItem)
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                playerItem.status != .unknown
            }, object: nil)
            let readyResult = XCTWaiter.wait(for: [ready], timeout: 10)
            let itemStatus = playerItem.status
            let itemDuration = CMTimeGetSeconds(playerItem.duration)
            player.playImmediately(atRate: 1)
            let advanced = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                CMTimeGetSeconds(player.currentTime()) > 0.5
            }, object: nil)
            let advancedResult = XCTWaiter.wait(for: [advanced], timeout: 6)
            let playedSeconds = CMTimeGetSeconds(player.currentTime())
            player.pause()
            let itemError = playerItem.error?.localizedDescription ?? "none"
            let diagnostic = "AVURLAsset duration=\(assetDuration), playable=\(assetPlayable), load=\(loadedResult.rawValue), error=\(assetError); AVPlayerItem status=\(itemStatus.rawValue), duration=\(itemDuration), ready=\(readyResult.rawValue), error=\(itemError); AVPlayer position=\(playedSeconds), advanced=\(advancedResult.rawValue)"
            print("Browser codec compatibility: \(diagnostic)")
            let playbackDiagnostic = XCTAttachment(string: diagnostic)
            playbackDiagnostic.name = "preview-browser-native-codec-compatibility"
            playbackDiagnostic.lifetime = .keepAlways
            add(playbackDiagnostic)
            player.replaceCurrentItem(with: nil)
            XCTAssertEqual(loadedResult, .completed, "The browser fixture asset must load")
            XCTAssertTrue(assetPlayable, "AVURLAsset must identify the actual browser fixture as playable")
            XCTAssertGreaterThan(assetDuration, 0.5, "AVURLAsset must retain the real fixture duration")
            XCTAssertLessThan(assetDuration, 5, "The 2.299-second fixture must have a plausible asset duration")
            XCTAssertEqual(readyResult, .completed, "AVPlayerItem must finish preparing")
            XCTAssertEqual(itemStatus, .readyToPlay, "AVPlayerItem must become ready for the real recording")
            XCTAssertGreaterThan(itemDuration, 0.5, "AVPlayerItem must expose the actual duration")
            XCTAssertLessThan(itemDuration, 5, "The 2.299-second fixture must have a plausible player duration")
            XCTAssertEqual(advancedResult, .completed, "AVPlayer must actually play the fixture, not merely prepare")
            XCTAssertGreaterThan(playedSeconds, 0.5, "The actual playback position must advance")
        }
#if os(iOS)
        let permission = addUIInterruptionMonitor(withDescription: "Microphone permission") { alert in
            print("Microphone permission interruption: \(alert.debugDescription)")
            let allow = alert.buttons.matching(NSPredicate(
                format: "label == %@ OR label == %@ OR label == %@ OR label == %@",
                "Allow", "OK", "Разрешить", "ОК")).firstMatch
            guard allow.exists else { return false }
            allow.tap()
            return true
        }
        defer { removeUIInterruptionMonitor(permission) }
#endif
        launch(dark: false, reset: true, awaitDailyEditor: false)
        resetWorkspaceAfterTest = true
        let day = dayKey()
        let microphone = control("record-microphone")
        require(microphone, "the native microphone gesture target")
        let captures = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "daily-capture-"))
        XCTAssertEqual(captures.count, 0, "The recording case must start with its own empty review dataset")
        capture("preview-meeting-empty-light")

#if os(macOS)
        microphone.click()
        var granted = false
        let voiceStarted = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            if !granted, let button = self.macMicrophoneButton() {
                let screen = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
                screen.name = "preview-mac-microphone-system-screen"
                screen.lifetime = .keepAlways
                self.add(screen)
                granted = true
                button.click()
            }
            return self.control("cancel-voice").exists
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [voiceStarted], timeout: 20), .completed, "Click starts a voice draft")
        XCTAssertEqual(captures.count, 0, "Mouse up cannot send the draft")
        capture("preview-mac-voice-draft-light")
        tapControl("cancel-voice")
        waitForRecordingIdle()
        XCTAssertEqual(captures.count, 0, "Cancellation must leave the Inbox empty")
        capture("preview-mac-voice-cancelled-light")
        microphone.click()
        require(control("send-voice"), "explicit desktop Send")
        Thread.sleep(forTimeInterval: 6.2)
        XCTAssertEqual(captures.count, 0, "The voice draft remains private until Send")
        tapControl("send-voice")
#else
        let tapPoint = microphone.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        tapPoint.tap()
        waitForRecordingIdle(acceptMicrophonePrompt: true)
        XCTAssertEqual(captures.count, 0, "An accidental tap must not create a voice capture")
        capture("preview-meeting-short-tap-discarded-light")
        let voiceStart = microphone.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        voiceStart.press(forDuration: 6.2)
#endif
        waitForRecordingIdle()
        let voice = app.buttons.matching(NSPredicate(format:
            "identifier BEGINSWITH %@ AND label BEGINSWITH %@", "daily-capture-", "Воспроизвести голосовое сообщение")).firstMatch
#if os(macOS)
        let feed = app.scrollViews.containing(.button, identifier: "daily-open-note-\(day)").firstMatch
#else
        let feed = control("daily-scroll")
#endif
        reveal(voice, in: feed)
        XCTAssertEqual(captures.count, 1, "One send must append exactly one real voice recording")
        capture("preview-meeting-voice-saved-light")
        voice.tap()
        let playing = app.buttons.matching(NSPredicate(format:
            "identifier BEGINSWITH %@ AND label BEGINSWITH %@", "daily-capture-", "Приостановить голосовое сообщение")).firstMatch
        XCTAssertTrue(playing.waitForExistence(timeout: 5), "The captured native file must be playable")
        playing.tap()
#if os(iOS)
        // Seek on the real paused waveform. A leftward gesture here must not
        // remove the message, even when it crosses the list swipe threshold.
        let voiceTrack = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier BEGINSWITH %@", "voice-progress-")).firstMatch
        require(voiceTrack, "the paused voice timeline")
        let voiceClock = app.staticTexts.matching(NSPredicate(
            format: "identifier BEGINSWITH %@", "voice-elapsed-")).firstMatch
        require(voiceClock, "the current position beside the waveform")
        func voiceTime() -> Int {
            let time = voiceClock.label
            let fields = time.split(separator: ":").compactMap { Int($0) }
            return fields.count == 2 ? fields[0] * 60 + fields[1] : -1
        }
        let far = voiceTrack.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
        let near = voiceTrack.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.5))
        far.tap()
        let jumped = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            voice.exists && voiceTime() >= 2
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [jumped], timeout: 5), .completed, "Tap to seek while paused")
        let farTime = voiceTime()
        far.press(forDuration: 0.1, thenDragTo: near)
        let scrubbed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            voice.exists && voiceTrack.exists && (0..<max(0, farTime)).contains(voiceTime())
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [scrubbed], timeout: 5), .completed,
                       "Seeking to the left preserves the paused voice message")
        capture("preview-voice-seek-paused-light")
#endif

        require(microphone, "the microphone before locking a voice message")
        let start = microphone.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
#if os(macOS)
        start.click()
#else
        start.press(forDuration: 1.0, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -110)),
                    withVelocity: .slow, thenHoldForDuration: 0.7)
#endif
        require(control("send-voice"), "a locked voice message after releasing the gesture")
        XCTAssertFalse(control("stop-meeting").exists, "Locking a voice must never silently change its type")
        XCTAssertFalse(control("daily-composer").exists, "The locked controls replace the input")
        require(control("pause-recording"), "the recording pause button")
        control("pause-recording").tap()
        require(control("resume-recording"), "the same paused recording")
        capture("preview-voice-locked-paused-light")
        require(control("voice-to-meeting"), "explicit conversion to a meeting")
        control("voice-to-meeting").tap()
        require(control("stop-meeting"), "the latched meeting Stop button after converting the recording")
        require(control("resume-recording"), "switching to a meeting preserves the pause")
        tapControl("open-live-meeting")
        let live = command("Заметки встречи")
        require(live, "the working note before finalization", timeout: 45)
        func assertSingleTransport() {
            require(control("resume-recording"), "the same paused mic in the working note")
            XCTAssertFalse(control("open-live-meeting").exists)
            XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "meeting-duration").count, 1)
            XCTAssertEqual(app.buttons.matching(identifier: "stop-meeting").count, 1)
            XCTAssertFalse(command("Завершить запись встречи").exists)
            let mode = control("recording-mode")
            let modeText = mode.label + (mode.value as? String ?? "")
            XCTAssertTrue(modeText.contains("Встреча"))
            XCTAssertTrue(modeText.contains("Пауза"))
        }
        assertSingleTransport()
        capture("preview-meeting-live-notes-light")
        func assertMeetingNotes(_ expected: String) {
            let exact = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                let field = self.command("Заметки встречи")
                return field.exists && self.normalized(field.value as? String ?? "") == expected
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [exact], timeout: 8), .completed,
                           "Typed notes must belong to the meeting, not a paragraph outside the block")
        }
#if os(iOS)
        let opening = "План."
        live.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 8))
        focusMeetingBody("live-input")
        document().typeText(opening)
        assertMeetingNotes(opening)
        assertSingleTransport()
        let line = live.descendants(matching: .other).firstMatch
        let tools = command("Добавить блок")
        let stop = control("stop-meeting")
        let viewport = app.webViews.firstMatch.frame.intersection(app.frame)
        XCTAssertTrue(keyboard.exists)
        XCTAssertTrue(line.exists)
        XCTAssertTrue(viewport.contains(line.frame))
        XCTAssertGreaterThanOrEqual(tools.frame.minY - line.frame.minY, 84, "Space for at least three lines")
        XCTAssertLessThanOrEqual(tools.frame.maxY, stop.frame.minY + 1)
        XCTAssertLessThanOrEqual(stop.frame.maxY, keyboard.frame.minY + 1)
        capture("preview-meeting-live-keyboard-light")
        waitForSaved()
#endif
#if os(macOS)
        tapControl("nav-daily")
#else
        tapControl("back-to-notes")
#endif
        require(control("open-live-meeting"), "return to the same working note from Daily")
        tapControl("resume-recording")
        require(control("pause-recording"), "resumed microphone after leaving notes")
#if os(macOS)
        // RN macOS flattens the parent View out of AX. The actual released
        // recording must retain its enabled Stop and exact recording phase.
        let releasedAt = ProcessInfo.processInfo.systemUptime
        let latched = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            ProcessInfo.processInfo.systemUptime - releasedAt >= 1.2 &&
                self.control("stop-meeting").exists && self.control("stop-meeting").isEnabled &&
                self.control("pause-recording").exists && !self.control("send-voice").exists
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [latched], timeout: 4), .completed,
                       "The real meeting must stay latched after releasing the mouse")
#else
        XCTAssertTrue(control("meeting-recording-bar").exists,
                      "Dragging upward must keep recording after the finger or mouse is released")
#endif
        capture("preview-meeting-locked-light")
#if os(iOS)
        func recordedSeconds() -> Int {
            let components = self.control("meeting-duration").label.split(separator: ":").compactMap { Int($0) }
            return components.count == 2 ? components[0] * 60 + components[1] : -1
        }
        let beforeBackground = recordedSeconds()
        XCTAssertGreaterThanOrEqual(beforeBackground, 0, "The meeting must expose its actual recorder duration")
        let backgroundWallStart = ProcessInfo.processInfo.systemUptime
        XCUIDevice.shared.press(.home)
        let backgroundAt = ProcessInfo.processInfo.systemUptime
        let backgroundInterval = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            ProcessInfo.processInfo.systemUptime - backgroundAt >= 1.5
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [backgroundInterval], timeout: 3), .completed)
        app.activate()
        require(control("stop-meeting"), "the same latched recording after returning from the background")
        let advanced = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in recordedSeconds() > beforeBackground }, object: nil)
        let backgroundResult = XCTWaiter.wait(for: [advanced], timeout: 5)
        let returnedClock = recordedSeconds()
        let backgroundWallToStop = ProcessInfo.processInfo.systemUptime - backgroundWallStart
        capture("preview-meeting-background-returned-light")
#endif
        control("stop-meeting").tap()
        waitForRecordingIdle()
        require(control("open-recorded-meeting"), "the saved meeting confirmation")
        let linkedMeeting = app.buttons.matching(NSPredicate(format:
            "identifier BEGINSWITH %@ AND label == %@", "daily-capture-", "Встреча")).firstMatch
        reveal(linkedMeeting, in: feed)
        XCTAssertEqual(captures.count, 2, "One voice and one linked meeting must be the only two daily captures")
        let linkedID = linkedMeeting.identifier
        capture("preview-meeting-linked-daily-light")
        linkedMeeting.tap()

        let notes = command("Заметки встречи")
        require(notes, "the real editable meeting body in WKWebView", timeout: 45)
#if os(iOS)
        // Finalize the actual native file before preserving the strict clock
        // assertion. Its saved block duration distinguishes a stale UI/bridge
        // clock from an audio timeline that stopped in the background.
        let finalizedProgress = command("Воспроизведение записи")
        XCTAssertTrue(finalizedProgress.waitForExistence(timeout: 5), "The saved native clip must expose its duration")
        let backgroundDiagnostic = "beforeClock=\(beforeBackground); returnedClock=\(returnedClock); wallToStop=\(backgroundWallToStop); savedProgress=\(String(describing: finalizedProgress.value)); savedProgressBounds=\(finalizedProgress.frame); appState=\(app.state.rawValue); keyboard=\(app.keyboards.firstMatch.exists)"
        print("Background continuity diagnostic: \(backgroundDiagnostic)")
        let continuity = XCTAttachment(string: backgroundDiagnostic)
        continuity.name = "preview-meeting-background-file-diagnostic"
        continuity.lifetime = .keepAlways
        add(continuity)
        if backgroundResult != .completed {
            capture("preview-meeting-background-finalized-diagnostic-light")
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "preview-meeting-background-finalized-accessibility"
            hierarchy.lifetime = .keepAlways
            add(hierarchy)
        }
        XCTAssertEqual(backgroundResult, .completed,
                       "The native recorder duration must advance across a real background transition")
#endif
#if os(iOS)
        assertMeetingNotes(opening)
        let thought = opening + " Проверить протокол."
        notes.tap()
        focusMeetingBody("input")
        capture("preview-meeting-body-focused-light")
        document().typeText(" Проверить протокол.")
#else
        let thought = "Проверить протокол."
        notes.tap()
        enter(thought, in: notes)
#endif
        assertMeetingNotes(thought)
        waitForSaved()
        capture("preview-meeting-notes-light")

        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        reveal(control(linkedID), in: feed)
        XCTAssertEqual(captures.count, 2, "A restart must preserve both captures without duplicate imports")
        capture("preview-meeting-daily-persisted-dark")
        control(linkedID).tap()
        require(command("Заметки встречи"), "the retained dark meeting body", timeout: 45)
        assertMeetingNotes(thought)
        let retainedAudio = command("Воспроизвести запись встречи")
        require(retainedAudio, "the retained native meeting recording")
        func playbackSeconds(total: Bool = false) -> Int {
            let slider = self.command("Позиция в записи")
            let progress = slider.exists ? slider : self.command("Воспроизведение записи")
            let value = progress.value
            func part(_ text: String, _ separator: String) -> String {
                let pieces = text.components(separatedBy: separator)
                if total { return pieces.count == 2 ? pieces[1] : "" }
                return pieces.first ?? ""
            }
            var text = part(value as? String ?? "", " из ")
            if !text.contains(":") {
                let elapsed = self.app.webViews.staticTexts.matching(NSPredicate(
                    format: "label MATCHES %@ OR value MATCHES %@",
                    "[0-9]+:[0-9]+ / [0-9]+:[0-9]+", "[0-9]+:[0-9]+ / [0-9]+:[0-9]+")).firstMatch
                if elapsed.exists {
                    let visible = elapsed.label.isEmpty ? (elapsed.value as? String ?? "") : elapsed.label
                    text = part(visible, " / ")
                }
            }
            let pieces = text.split(separator: ":").compactMap { Int($0) }
            if pieces.count == 2 { return pieces[0] * 60 + pieces[1] }
            // Some WebKit AX versions expose a numeric progress value instead
            // of aria-valuetext. Only zero has an unambiguous shared meaning.
            if let number = value as? NSNumber, number.doubleValue == 0 { return 0 }
            return -1
        }
        func waitForPlayback(_ description: String, timeout: TimeInterval = 8, _ condition: @escaping () -> Bool) {
            let expected = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [expected], timeout: timeout), .completed, description)
        }
        retainedAudio.tap()
        require(command("Приостановить запись встречи"), "actual native playback of the retained meeting file")
        waitForPlayback("The native playback position must really advance") { playbackSeconds() >= 1 }
        command("Приостановить запись встречи").tap()
        require(retainedAudio, "the paused native recording")
        let pausedAt = playbackSeconds()
        XCTAssertGreaterThanOrEqual(pausedAt, 1, "Pausing must retain the nonzero playhead")
        let pauseStarted = ProcessInfo.processInfo.systemUptime
        waitForPlayback("Observe a real pause interval", timeout: 3) {
            ProcessInfo.processInfo.systemUptime - pauseStarted >= 1.2
        }
        XCTAssertEqual(playbackSeconds(), pausedAt, "The paused native playhead must stay still")
        let timeline = command("Позиция в записи")
        require(timeline, "the native playback slider while paused")
        let beginning = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
#if os(macOS)
        beginning.click()
#else
        beginning.tap()
#endif
        waitForPlayback("A paused seek must move the playhead without resuming") {
            retainedAudio.exists && playbackSeconds() == 0
        }
        capture("preview-meeting-seek-paused-dark")
        retainedAudio.tap()
        require(command("Приостановить запись встречи"), "resuming the paused native recording")
        waitForPlayback("Resume must advance from the new position") { playbackSeconds() >= 1 }
        // A live meeting with backgrounding lasted 18s on a busy Simulator.
        // Restarting at zero needs the actual clip duration plus the time for
        // AX to expose the stopped state, within the same overall test budget.
        let length = playbackSeconds(total: true)
        let endTimeout = TimeInterval(min(45, max(15, (length > 0 ? length : 18) + 5)))
        waitForPlayback("Natural end must clear the native player and reset its position", timeout: endTimeout) {
            retainedAudio.exists && playbackSeconds() == 0
        }
        capture("preview-meeting-playback-ended-dark")
        retainedAudio.tap()
        require(command("Приостановить запись встречи"), "replaying the naturally ended native recording")
        waitForPlayback("Replay must really start and advance again") { playbackSeconds() >= 1 }
        command("Приостановить запись встречи").tap()
        capture("preview-meeting-notes-persisted-dark")
#if os(macOS)
        captureSavedInterruptedMeeting()
#endif

        // tearDown relaunches with the same UUID-scoped guarded reset, deletes
        // both notes and their native audio, and verifies the empty UI. Avoid
        // duplicating that cleanup with two more editor/menu traversals here.
    }

    private func dayKey(_ offset: Int = 0) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: formatter.calendar.date(byAdding: .day, value: offset, to: Date())!)
    }

    private func reveal(_ target: XCUIElement, in feed: XCUIElement) {
        XCTAssertTrue(target.exists || target.waitForExistence(timeout: 8), "The expected daily control is missing")
        XCTAssertTrue(feed.exists || feed.waitForExistence(timeout: 8), "The native daily scroll view is missing")
#if os(macOS)
        let maxScrolls = 8
#else
        let maxScrolls = 40
#endif
        for _ in 0..<maxScrolls {
#if os(macOS)
            let viewport = feed.frame.intersection(app.windows.firstMatch.frame)
#else
            let viewport = feed.frame.intersection(app.frame)
#endif
            let frame = target.frame
            if !frame.isEmpty && !viewport.isEmpty && viewport.insetBy(dx: -1, dy: -1).contains(frame) {
                // After a long draft in 50953956925, resolving a single
                // visible row took 4.3 s. Check enabled and hittable too.
                require(target, "a fully visible daily control")
                return
            }
            XCTAssertFalse(viewport.isEmpty, "The daily scroll view must have a visible viewport")
#if os(macOS)
            feed.scroll(byDeltaX: 0, deltaY: frame.midY > viewport.midY ? -120 : 120)
#else
            let start = app.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: viewport.midX - app.frame.minX,
                                     dy: viewport.midY - app.frame.minY))
            let delta: CGFloat = frame.midY > viewport.midY ? -32 : 32
            start.press(forDuration: 0.05,
                        thenDragTo: start.withOffset(CGVector(dx: 0, dy: delta)),
                        withVelocity: .slow, thenHoldForDuration: 0.2)
#endif
        }
        XCTFail("The daily control did not become fully visible after bounded scrolling")
    }

#if os(iOS)
    func testNativeTaskInputPreview() {
        resetWorkspaceAfterTest = true
        // Keep the independent Unicode draft and restart checks within the existing cap.
        executionTimeAllowance = 180
        let day = dayKey()
        launch(dark: false, reset: true)
        let taskText = "Собрать идеи для интерфейса"
        let addTask = app.buttons["add-task-\(day)"]
        require(addTask, "the Add task button")
        addTask.tap()
        let taskField = app.textFields["daily-task-input"]
        require(taskField, "the native task input", timeout: 15)
        dismissKeyboardIntroduction()
        capture("preview-daily-task-input-ready-light")
        taskField.typeText(taskText)
        dismissKeyboardIntroduction()
        assertNativeDraftValue("daily-task-input", equals: taskText,
                               "Rapid typing must preserve the exact task text before saving")
        capture("preview-daily-task-input-typed-light")
        taskField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: taskText.count))
        assertNativeDraftValue("daily-task-input", equals: "", "Deleting a native draft must clear it")
        capture("preview-daily-task-input-first-cleared-light")
        let emojiDraft = "🧩 Идея для интерфейса"
        taskField.typeText(emojiDraft)
        assertNativeDraftValue("daily-task-input", equals: emojiDraft,
                               "Rapid native input must preserve emoji and Cyrillic together")
        capture("preview-daily-task-input-emoji-light")
        taskField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: emojiDraft.count))
        assertNativeDraftValue("daily-task-input", equals: "", "Deleting an emoji draft must clear it")
        capture("preview-daily-task-input-cleared-light")
        taskField.typeText(taskText)
        assertNativeDraftValue("daily-task-input", equals: taskText,
                               "The exact task draft must be restored before saving")
        // A broad AX query took 14.32 s on the full tree in 49064862332.
        // Query the actual button directly and keep the scenario's 180 s limit.
        let save = app.buttons["save-daily-task"]
        require(save, "the task Save button", timeout: 30)
        save.tap()
        let savedTask = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", taskText)).firstMatch
        require(savedTask, "the saved task with its exact text")
        XCTAssertEqual(savedTask.value as? String, "checkbox, unchecked")
        capture("preview-daily-task-saved-light")
        savedTask.tap()
        let checked = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "checkbox, checked"), object: savedTask)
        XCTAssertEqual(XCTWaiter.wait(for: [checked], timeout: 10), .completed,
                       "Tapping the checkbox must complete this task")
        capture("preview-daily-task-checked-light")

        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        require(savedTask, "the saved task after restarting")
        XCTAssertEqual(savedTask.label, taskText, "The exact native task must survive app restart")
        XCTAssertEqual(savedTask.value as? String, "checkbox, checked")
        capture("preview-daily-task-persisted-dark")
    }
#endif

    /// A disposable account on runner loopback. Only the file panel selection
    /// is deterministic. The transfer, folder and publication APIs are real.
    func testFilesPreview() {
#if os(iOS)
        // Run 52249176128 reached the last publication at 209.7s, before cleanup.
        executionTimeAllowance = 240
#else
        executionTimeAllowance = 180
#endif
        resetWorkspaceAfterTest = true
        app.launchEnvironment["DOOMPILE_REVIEW_STORAGE_KEY"] =
            "doompile:v2:https://preview.invalid:files:" + UUID().uuidString.lowercased()
        let note = "00000000-0000-4000-8000-000000000209"
        func openFiles() {
#if os(iOS)
            tapControl("nav-notes")
#endif
            tapControl("nav-files")
        }
        let menu = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "file-menu-")).firstMatch
        launch(dark: false, awaitDailyEditor: false)
#if os(iOS)
        control("nav-search").press(forDuration: 0.9)
        // The connected profile also includes contacts, meetings and agents.
        // On iPhone the sharing row is below the first screen of settings.
        let publicLogin = control("public-login")
        XCTAssertTrue(publicLogin.waitForExistence(timeout: 12))
        if !publicLogin.isHittable { app.swipeUp() }
#else
        tapControl("nav-profile")
#endif
        tapControl("public-login")
        let login = control("login-field")
        require(login, "public handle in the profile")
        login.tap()
        enter("guide", in: login)
        capture("preview-files-login-light")
        tapControl("login-save")
        let saved = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !login.exists }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [saved], timeout: 8), .completed, "saved the public handle")
        openFiles()
        require(control("files-upload"), "file upload on the initially empty account")
        capture("preview-files-empty-light")
        tapControl("files-new-folder")
        let name = control("file-name")
        require(name, "new folder name")
        name.tap()
        enter("Travel", in: name)
        tapControl("file-name-save")
        let folder = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Travel.")).firstMatch
        require(folder, "new folder")
        folder.tap()
        require(control("files-up"), "breadcrumb in the new folder")
        tapControl("files-upload")
        require(menu, "the native file upload")
        capture("preview-files-folder-light")
        menu.tap()
        tapControl("file-download")
        require(menu, "the authenticated native download")
        menu.tap()
        tapControl("file-share")
        require(control("link-publish"), "private file link editor")
        capture("preview-files-share-light")
        tapControl("link-publish")
        require(control("link-copy"), "published file link")
        capture("preview-files-link-light")

        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        openFiles()
        require(folder, "saved folder after relaunch")
        folder.tap()
        require(menu, "shared file after relaunch")
        capture("preview-files-folder-dark")
#if os(iOS)
        tapControl("files-search")
        require(control("files-query"), "file search inside the folder")
        swipeBack()
        require(control("files-up"), "the folder, one level below file search")
        assertHidden("files-query")
        let file = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Маршрут.txt.")).firstMatch
        require(file, "the file inside the restored directory")
        // The breadcrumbs become a drop target after lift. Resolve the
        // destination before the breadcrumb itself leaves the AX tree.
        let root = control("files-path-root")
        require(root, "breadcrumb before dragging the file up one level")
        let up = app.coordinate(withNormalizedOffset: .zero).withOffset(
            CGVector(dx: app.frame.width * 0.4, dy: root.frame.midY - app.frame.minY))
        let source = file.coordinate(withNormalizedOffset: CGVector(dx: 0.43, dy: 0.5))
        source.press(forDuration: 1.15, thenDragTo: up, withVelocity: .slow, thenHoldForDuration: 0.36)
        XCTAssertTrue(control("files-empty").waitForExistence(timeout: 10), "dragging should empty the folder")
        swipeBack()
        require(folder, "the same folder in its parent after swiping back")
        require(file, "the moved file next to the original folder")
        assertHidden("files-up")
        capture("preview-back-files-dark")
        tapControl("library-notes")
#endif
        tapControl("note-" + note)
        require(control("note-public-status"), "ahead indicator on the edited note")
        capture("preview-files-note-dark")
        tapControl("note-more")
        tapControl("note-history")
        require(control("history-public"), "jump to the published version")
        capture("preview-files-history-dark")
        tapControl("history-public")
        require(control("history-restore"), "historical snapshot")
        tapControl("history-publish")
        require(control("link-copy"), "published note controls")
        capture("preview-files-note-link-dark")
    }

    private func tapControl(_ identifier: String) {
        let target = control(identifier)
        require(target, identifier)
        target.tap()
    }

    /// Start with an empty isolated store, schedule a series and navigate its
    /// individual notes. Do not rely on notes from the recording fixture.
    func testPlanningPreview() {
#if os(iOS)
        // The original journey took up to 172.6s (49050509593). Also drive
        // agenda input and verify the retained document after assigning it again.
        executionTimeAllowance = 240
#endif
        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("capture-options")
        require(control("schedule-meeting"), "capture actions")
        capture("preview-capture-actions-light")
        tapControl("schedule-meeting")
        let name = "План на неделю"
        tapControl("meeting-title")
        enter(name, in: control("meeting-title"))
        assertInput("meeting-title", equals: name)
        require(control("meeting-save"), "the primary action above the keyboard")
        capture("preview-planning-keyboard-light")
#if os(iOS)
        control("meeting-title").typeText("\n")
#endif
        tapControl("meeting-now")
        tapControl("meeting-repeat")
        tapControl("repeat-weekly")
        capture("preview-planning-weekly-light")
        tapControl("meeting-save")
        require(control("next-meeting"), "open the next occurrence")
        requireDocument("the current meeting note")
        waitForSaved()
        capture("preview-planning-current-light")
        tapControl("next-meeting")
        require(control("previous-meeting"), "the previous meeting context")
        requireDocument("the next meeting note")
        tapControl("previous-meeting")
        require(control("open-previous-meeting"), "open the previous document from its expanded brief")
        capture("preview-planning-previous-light")
        waitForSaved()
        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        let event = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", "event-", name)).firstMatch
        require(event, "the saved series after restart")
        capture("preview-planning-agenda-dark")
        event.tap()
        tapControl("next-meeting")
        require(control("previous-meeting"), "the same saved occurrence")
        tapControl("edit-event")
        require(control("meeting-unschedule"), "remove one occurrence from the calendar")
        capture("preview-planning-exception-dark")
        tapControl("meeting-unschedule")
        tapControl("confirm-unschedule")
        assertHidden("edit-event")
        requireDocument("the meeting's note retained after removing the event")
        capture("preview-planning-retained-dark")
        waitForSaved()

        tapControl("note-more")
        tapControl("schedule-note")
        let agenda = "Проверить срок"
        let sheet = app.scrollViews.containing(.any, identifier: "meeting-repeat").firstMatch
        for id in ["meeting-add-agenda", "meeting-agenda"] {
            let item = control(id)
            if item.waitForExistence(timeout: 5), !item.isHittable { reveal(item, in: sheet) }
            tapControl(id)
        }
        enter(agenda, in: control("meeting-agenda"))
        assertInput("meeting-agenda", equals: agenda)
        tapControl("meeting-save")
        require(control("edit-event"), "a new date on the retained meeting note")
        let restored = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let field = self.command("Заметки встречи")
            return field.exists && self.normalized(field.value as? String ?? "") == agenda
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [restored], timeout: 10), .completed,
                       "Assigning a date to a retained note must keep the new agenda in its meeting block")
        waitForSaved()
        capture("preview-planning-reassigned-dark")
        app.terminate()
        launch(dark: true, reset: true, awaitDailyEditor: false)
        XCTAssertFalse(event.exists)
    }

    /// Check the same conference address in the editor and a later occurrence.
    /// No external site is opened during review.
    func testLinksPreview() {
#if os(iOS)
        // The larger weekly series test in 49050509593 used 172.6 seconds.
        executionTimeAllowance = 180
#endif
        let address = "https://meet.example.org/1"
        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("add-meeting-" + dayKey())
        tapControl("meeting-now")
        tapControl("meeting-repeat")
        tapControl("repeat-weekly")
        let sheet = app.scrollViews.containing(.any, identifier: "meeting-repeat").firstMatch
        for id in ["meeting-add-agenda", "meeting-agenda"] {
            let item = control(id)
            if item.waitForExistence(timeout: 5), !item.isHittable { reveal(item, in: sheet) }
            tapControl(id)
        }
        enter(address, in: control("meeting-agenda"))
        assertInput("meeting-agenda", equals: address)
#if os(iOS)
        // The text view used to be clipped to 4.3 points when the keyboard
        // appeared under a weekly schedule, see 49064840349.
        let agenda = control("meeting-agenda")
        let visible = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let field = agenda.frame, submit = self.control("meeting-save").frame
            return agenda.isHittable && field.height >= 62 && field.maxY <= submit.minY
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [visible], timeout: 6), .completed)
        capture("preview-bookmark-agenda-keyboard")
#endif
        tapControl("meeting-save")
        require(control("next-meeting"), "a repeating meeting")
        requireDocument("the meeting document")
#if os(iOS)
        // The surrounding TextView has the same value but a 98 pt frame.
        // Tapping its center puts the caret below the 24 pt address.
        let link = app.webViews.links.matching(NSPredicate(format: "label == %@", address)).firstMatch
#else
        let link = app.webViews.descendants(matching: .any).matching(NSPredicate(
            format: "label == %@ OR value == %@", address, address)).firstMatch
#endif
        require(link, "the literal address in the meeting agenda")
        link.tap()
        // WebKit exposes a link title (no AX label) on macOS, see 49059892847.
        let site = "Открыть meet.example.org"
#if os(macOS)
        let action = app.webViews.links.matching(NSPredicate(format: "title == %@", site)).firstMatch
#else
        let action = command(site)
#endif
        require(action, "the real site preview before following a link")
        capture("preview-bookmark-site-light")
        command("Закрыть ссылку").tap()
        tapControl("next-meeting")
        require(control("previous-meeting"), "the next independent meeting")
        tapControl("meeting-links")
        require(control("meeting-url"), "the reusable site from the series")
        XCTAssertTrue(control("meeting-url").label.contains("meet.example.org"))
        capture("preview-bookmark-series-light")
        app.terminate()
        launch(dark: true, reset: true, awaitDailyEditor: false)
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'event-'")).count, 0)
    }

    /// A meeting created first must move below the first task. Check the
    /// diagonal approach to both types of action in the real Daily scroll view.
    func testPlanActionsPreview() {
#if os(iOS)
        executionTimeAllowance = 180
#endif
        resetWorkspaceAfterTest = true
        launch(dark: true, reset: true, awaitDailyEditor: false)
        let day = dayKey()
        let title = "Обсуждение"
        let task = "План"
        tapControl("add-meeting-" + day)
        tapControl("meeting-title")
        enter(title, in: control("meeting-title"))
        assertInput("meeting-title", equals: title)
#if os(iOS)
        control("meeting-title").typeText("\n")
#endif
        tapControl("meeting-now")
        tapControl("meeting-save")
        require(control("edit-event"), "scheduled note")
#if os(macOS)
        tapControl("nav-daily")
#else
        tapControl("back-to-notes")
#endif
        let event = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                                                    "event-", title)).firstMatch
        require(event, "the only scheduled meeting")
        capture("preview-plan-meeting-dark")
        tapControl("add-task-" + day)
#if os(iOS)
        let input = app.textFields["daily-task-input"]
#else
        let input = control("daily-task-input")
        input.tap()
#endif
        require(input, "inline task input")
        enter(task, in: input)
        assertInput("daily-task-input", equals: task)
        tapControl("save-daily-task")
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                                                  "daily-task-", task)).firstMatch
        require(row, "saved task above meetings")
        require(event, "meeting below the task")
        XCTAssertLessThan(row.frame.maxY, event.frame.minY)
        XCTAssertFalse(control("recording-mode").exists)
        XCTAssertFalse(control("locked-voice").exists)
        capture("preview-plan-task-first-dark")
#if os(iOS)
        let y = row.frame.midY
        let eventY = event.frame.midY
        let lead = row.coordinate(withNormalizedOffset: CGVector(dx: 0.17, dy: 0.5))
        lead.press(forDuration: 0.08, thenDragTo: lead.withOffset(CGVector(dx: 95, dy: -30)),
                   withVelocity: .slow, thenHoldForDuration: 0.22)
        let pin = control("swipe-right")
        require(pin, "the task can be pinned with the same gesture as a note")
        XCTAssertEqual(pin.label, "Закрепить")
        XCTAssertEqual(row.frame.midY, y, accuracy: 1)
        XCTAssertEqual(event.frame.midY, eventY, accuracy: 1)
        XCTAssertFalse(control("save-task").exists)
        capture("preview-plan-task-revealed-dark")
        let trail = event.coordinate(withNormalizedOffset: CGVector(dx: 0.81, dy: 0.5))
        trail.press(forDuration: 0.08, thenDragTo: trail.withOffset(CGVector(dx: -155, dy: 58)),
                    withVelocity: .slow, thenHoldForDuration: 0.22)
        let edit = control("swipe-left")
        require(edit, "only the meeting's parameters")
        XCTAssertFalse(pin.exists)
        XCTAssertFalse(control("meeting-title").exists)
        XCTAssertEqual(row.frame.midY, y, accuracy: 1)
        XCTAssertEqual(event.frame.midY, eventY, accuracy: 1)
        XCTAssertFalse(control("daily-open-note-" + dayKey(-1)).exists)
        capture("preview-plan-meeting-revealed-dark")
        edit.tap()
#else
        let edit = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "actions-event-")).firstMatch
        event.hover()
        require(edit, "meeting properties without a drag")
        edit.tap()
#endif
        assertInput("meeting-title", equals: title)
        capture("preview-plan-meeting-properties-dark")
        app.buttons["Закрыть"].firstMatch.tap()
        require(event, "unchanged meeting after cancelling properties")
        let properties = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "actions-task-")).firstMatch
#if os(iOS)
        XCTAssertFalse(properties.exists)
        row.press(forDuration: 1.24)
#else
        row.hover()
        require(properties, "task properties without a drag")
        properties.tap()
#endif
        require(control("row-task-edit"), "a task has its own actions, including properties")
        require(control("row-delete"), "delete without opening")
        XCTAssertFalse(control("note-more").exists, "lifting the finger did not open the task")
        capture("preview-plan-task-menu-dark")
        tapControl("row-task-edit")
        require(control("task-status-todo"), "current status")
        require(control("save-task"), "save the properties")
        capture("preview-plan-task-properties-dark")
        tapControl("save-task")
        require(row, "unchanged task")
        XCTAssertLessThan(row.frame.maxY, event.frame.minY)
        XCTAssertFalse(control("recording-mode").exists)
        XCTAssertFalse(control("locked-voice").exists)
    }

    /// Four ordinary meetings safely exceed both the phone and desktop summary.
    func testAgendaPreview() {
#if os(iOS)
        // The schedule + two relaunches in 49050509593 used 172.6 seconds.
        executionTimeAllowance = 180
#endif
        launch(dark: false, reset: true, awaitDailyEditor: false)
        let day = dayKey()
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'event-'"))
        let all = "all-meetings-" + day
        XCTAssertEqual(rows.count, 0)
        for name in ["Обед", "Кофе", "Кино", "Бег"] {
            tapControl("add-meeting-" + day)
            tapControl("meeting-title")
            enter(name, in: control("meeting-title"))
            assertInput("meeting-title", equals: name)
#if os(iOS)
            control("meeting-title").typeText("\n")
#endif
            tapControl("meeting-now")
            tapControl("meeting-save")
            require(control("edit-event"), "scheduled note")
#if os(macOS)
            tapControl("nav-daily")
#else
            tapControl("back-to-notes")
#endif
        }
        require(control(all), "expand the shortened agenda")
#if os(macOS)
        XCTAssertEqual(rows.count, 3)
#else
        XCTAssertEqual(rows.count, 2)
#endif
        capture("preview-agenda-summary-light")
        tapControl(all)
        let complete = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in rows.count == 4 }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [complete], timeout: 8), .completed)
        capture("preview-agenda-all-light")
#if os(iOS)
        tapControl("calendar-toggle")
#endif
        tapControl("open-week")
        require(control("week-day-" + day), "today in the weekly agenda")
        capture("preview-agenda-week-light")
        app.terminate()
        launch(dark: true, reset: true, awaitDailyEditor: false)
        XCTAssertEqual(rows.count, 0)
        XCTAssertFalse(control(all).exists)
    }

    /// A parent, a task and a linked person, before and after a dark relaunch.
    func testOutlinePreview() {
#if os(iOS)
        // 175.4 s on 50953956925 including a hot theme change and cleanup.
        executionTimeAllowance = 210
#endif
        func fillProperty(_ identifier: String, _ text: String) {
#if os(iOS)
            // Both titles have already exercised the system keyboard. A tap
            // here would mask a missing caret when the input changes.
            let field = app.textFields[identifier]
            XCTAssertTrue(field.waitForExistence(timeout: 12))
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 8))
            XCTAssertTrue(field.isHittable)
            field.typeText(text)
            assertNativeDraftValue(identifier, equals: text, "The focused field must receive the whole value", in: field)
#else
            tapControl(identifier)
            enter(text, in: control(identifier))
            assertInput(identifier, equals: text)
#endif
        }
        let parent = "Мастерская"
        let child = "Эскизы"
        let person = "Анна"
        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("nav-notes")
        tapControl("create-note")
        let first = requireDocument("the new parent")
        first.tap()
        enter(parent, in: first)
        assertDocumentValue(parent, in: first)
        tapControl("pin-document")
        tapControl("note-more")
        tapControl("add-child")
        let second = requireDocument("the child")
        second.tap()
        enter(child, in: second)
        assertDocumentValue(child, in: second)
        tapControl("note-more")
        tapControl("note-to-task")
        require(control("task-properties-edit"), "the same child with a task status")
        tapControl("note-add")
        capture("preview-note-add-light")
        tapControl("note-add-property")
        fillProperty("property-name", "Ведёт")
        tapControl("property-kind-note")
        fillProperty("property-search", person)
        tapControl("property-create-reference")
        capture("preview-property-sheet-light")
        tapControl("property-save")
        let reference = command("Открыть " + person)
        require(reference, "the owner reference below the title")
        waitForSaved()
        capture("preview-linked-task-light")
        reference.tap()
        let backlink = command("Открыть " + child)
        require(backlink, "the incoming task on the person's note")
        capture("preview-person-backlinks-light")
        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        tapControl("nav-notes")
        let parents = app.buttons.matching(NSPredicate(
            format: "(identifier BEGINSWITH %@ OR identifier BEGINSWITH %@) AND label == %@",
            "note-", "desktop-favorite-", parent))
        let children = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH %@ AND label == %@", "note-", child))
        require(children.firstMatch, "the only child under its parent")
        XCTAssertEqual(parents.count, 2)
        XCTAssertEqual(children.count, 1)
        capture("preview-library-tree-dark")
        app.buttons["Свернуть " + parent].tap()
        let hidden = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in children.count == 0 }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [hidden], timeout: 8), .completed)
        capture("preview-library-folded-dark")
        app.buttons["Развернуть " + parent].tap()
        require(children.firstMatch, "the child on expansion")
        children.firstMatch.tap()
        require(reference, "the saved reference after restart and appearance change", timeout: 45)
        capture("preview-linked-task-dark")
        let up = command("Открыть родительскую заметку " + parent)
        require(up, "the parent shortcut")
        up.tap()
        require(backlink, "the original child in its parent's tasks")
        capture("preview-note-children-dark")
        app.terminate()
        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("nav-notes")
        require(control("create-note"), "empty library after cleanup")
        XCTAssertEqual(parents.count, 0)
        XCTAssertEqual(children.count, 0)
    }

    // The top of a long TextView scrolls offscreen when we follow the last
    // word, so isHittable on the whole field can fail even with a visible end.
    private func assertLongDocument(_ expected: String, lastLine: String,
                                    file: StaticString = #filePath, line: UInt = #line) {
#if os(iOS)
        let field = document()
        let added = app.webViews.staticTexts[lastLine].firstMatch
        let shown = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard let current = try? field.snapshot(), current.isEnabled,
                  let value = current.value as? String,
                  self.normalized(value) == self.normalized(expected),
                  let last = try? added.snapshot(), !last.frame.isEmpty else { return false }
            return self.app.webViews.firstMatch.frame.contains(last.frame)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [shown], timeout: 45), .completed,
                       "Expected a complete note with the last line in view: \(lastLine)",
                       file: file, line: line)
        XCTAssertFalse(control("redbox-error").exists, file: file, line: line)
#else
        assertDocument(expected, file: file, line: line)
#endif
    }

    private func restoreFromTrash(_ title: String, sample: String) {
        XCTAssertFalse(control("undo-delete").exists)
#if os(macOS)
        tapControl("nav-profile")
#else
        let search = control("nav-search")
        require(search, "return to profile from navigation")
        search.press(forDuration: 0.9)
#endif
        require(control("settings-appearance"), "profile")
        let trash = control("trash")
        XCTAssertTrue(trash.waitForExistence(timeout: 10))
        let profile = app.scrollViews.containing(.button, identifier: "trash").firstMatch
        for _ in 0..<4 {
            if trash.isHittable { break }
#if os(macOS)
            profile.scroll(byDeltaX: 0, deltaY: -180)
#else
            profile.swipeUp(velocity: .slow)
#endif
        }
        tapControl("trash")
        let restore = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label == %@",
                                                       "restore-trash-", "Восстановить " + title)).firstMatch
        require(restore, "the archived item with the original title")
        capture(sample)
        restore.tap()
        let restored = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !restore.exists }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [restored], timeout: 8), .completed)
        require(trash, "profile after restoring the archived item")
    }

    /// Exercise both paths into the same ordinary note, starting with no data.
    func testLibraryPreview() {
#if os(iOS)
        // 50953956925 needed 120 s through the first Inbox row alone;
        // restoration, moving the saved message and cleanup follow.
        executionTimeAllowance = 240
#endif
        let text = "План поездки\n" + (1...24).map { "День \($0)" }.joined(separator: "\n") + "\nСмета"
        let message = "Взять билеты"
        launch(dark: false, reset: true, awaitDailyEditor: false)
#if os(iOS)
        let composer = app.textViews["daily-composer"].firstMatch
#else
        let composer = control("daily-composer")
#endif
        func checkComposer(_ value: String) {
#if os(iOS)
            // Re-querying all descendants after typing cost 6.8s in 50821207454.
            assertNativeDraftValue("daily-composer", equals: value, "The complete draft must survive", in: composer)
#else
            assertInput("daily-composer", equals: value)
#endif
        }
        require(composer, "daily-composer")
        composer.tap()
        enter(text, in: composer)
        checkComposer(text)
#if os(iOS)
        // Check the native text field itself. The composer container also
        // includes two rows of controls that do not hold any draft text.
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.exists)
        let initialFrame = composer.frame
        XCTAssertGreaterThanOrEqual(initialFrame.height, 5 * 22 + 11 + 10)
        XCTAssertLessThanOrEqual(initialFrame.maxY, keyboard.frame.minY)
#endif
        capture("preview-library-multiline-light")
        tapControl("expand-draft")
        assertLongDocument(text, lastLine: "Смета")
        require(control("create-draft-note"), "confirmation for a still local draft")
        assertHidden("nav-daily")
        assertHidden("nav-search")
        assertHidden("nav-notes")
        XCTAssertGreaterThanOrEqual(app.webViews.firstMatch.frame.minY, control("create-draft-note").frame.maxY)
        capture("preview-library-expanded-local-light")
#if os(macOS)
        app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
#else
        swipeBack()
#endif
        checkComposer(text)
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'daily-capture-'"))
        XCTAssertEqual(rows.count, 0, "Expansion alone cannot create a note or link")
        tapControl("expand-draft")
        assertLongDocument(text, lastLine: "Смета")
        tapControl("create-draft-note")
        assertLongDocument(text, lastLine: "Смета")
        waitForSaved()
        capture("preview-library-draft-note-light")
#if os(macOS)
        tapControl("nav-daily")
        let feed = app.scrollViews.containing(.button, identifier: "daily-open-note-\(dayKey())").firstMatch
#else
        tapControl("back-to-notes")
        let feed = control("daily-scroll")
#endif
        require(composer, "daily-composer")
        composer.tap()
        enter(message, in: composer)
        checkComposer(message)
#if os(iOS)
        XCTAssertLessThanOrEqual(composer.frame.height, 46, "The next draft starts at one line")
#endif
        tapControl("send-capture")
        let row = app.buttons.matching(NSPredicate(format: "label == %@", message)).firstMatch
        reveal(row, in: feed)
        let original = row.identifier
        XCTAssertTrue(original.hasPrefix("daily-capture-"))
#if os(iOS)
        // Drive a horizontal gesture inside the real scroll view, including
        // restoring the same block before filing it into the long note.
        XCTAssertTrue(keyboard.exists)
        let composerTop = composer.frame.minY
        let keyboardTop = keyboard.frame.minY
        let start = row.coordinate(withNormalizedOffset: CGVector(dx: 0.76, dy: 0.5))
        start.press(forDuration: 0.09, thenDragTo: start.withOffset(CGVector(dx: -134, dy: 22)),
                    withVelocity: .slow, thenHoldForDuration: 0.14)
        let remove = app.buttons["swipe-left"].firstMatch
        require(remove, "a long swipe exposes the delete command without executing it")
        XCTAssertTrue(row.exists)
        XCTAssertFalse(control("confirm-remove-capture").exists)
        XCTAssertFalse(control("undo-delete").exists)
        XCTAssertTrue(keyboard.exists)
        XCTAssertEqual(composer.frame.minY, composerTop, accuracy: 1)
        XCTAssertEqual(keyboard.frame.minY, keyboardTop, accuracy: 1)
        capture("preview-inbox-swiped-light")
        remove.tap()
#else
        let actions = "capture-actions-" + String(original.dropFirst("daily-capture-".count))
        row.hover()
        tapControl(actions)
        tapControl("remove-capture")
        require(control("cancel-remove-capture"), "cancel before changing the Inbox")
        capture("preview-inbox-cancel-light")
        tapControl("cancel-remove-capture")
        require(row, "the same message after cancelling")
        XCTAssertEqual(row.identifier, original)
        XCTAssertFalse(control("undo-delete").exists)
        row.hover()
        tapControl(actions)
        tapControl("remove-capture")
#endif
        let confirm = control("confirm-remove-capture")
        require(confirm, "separate message confirmation")
        capture("preview-inbox-confirm-light")
        confirm.tap()
        let removed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !row.exists }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [removed], timeout: 8), .completed)
        restoreFromTrash(message, sample: "preview-inbox-trash-light")
        tapControl("nav-daily")
        reveal(row, in: feed)
        XCTAssertEqual(row.identifier, original)
#if os(iOS)
        row.press(forDuration: 0.72)
#else
        row.tap()
#endif
        let file = control("file-capture")
        require(file, "the message actions including file into note")
        capture("preview-message-actions-light")
        file.tap()
        let target = app.buttons.matching(NSPredicate(format:
            "identifier BEGINSWITH 'capture-target-' AND label CONTAINS %@", "План поездки")).firstMatch
        require(target, "the only long note just created from the draft")
        capture("preview-library-choose-light")
        target.tap()
        assertLongDocument(text + "\n" + message, lastLine: message)
        capture("preview-library-filed-light")
        waitForSaved()
#if os(macOS)
        tapControl("nav-daily")
#else
        tapControl("back-to-notes")
#endif
        let clip = app.buttons.matching(NSPredicate(format:
            "identifier BEGINSWITH 'daily-capture-' AND label CONTAINS %@ AND label CONTAINS %@",
            message, "План поездки")).firstMatch
        reveal(clip, in: feed)
        XCTAssertTrue(clip.isHittable)
        capture("preview-library-receipts-light")
        app.terminate()
        launch(dark: true, reset: true, awaitDailyEditor: false)
        XCTAssertFalse(row.exists)
    }

#if os(macOS)
    private static func resizeWindow(_ window: XCUIElement, to width: CGFloat, height: CGFloat? = nil) {
        let edge = window.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5))
            .withOffset(CGVector(dx: -1, dy: 0))
        let end = edge.withOffset(CGVector(dx: width - window.frame.width, dy: 0))
        edge.click(forDuration: 0.2, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.2)
        XCTAssertEqual(window.frame.width, width, accuracy: 3)
        if let height {
            let bottom = window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1))
                .withOffset(CGVector(dx: 0, dy: -1))
            let target = bottom.withOffset(CGVector(dx: 0, dy: height - window.frame.height))
            bottom.click(forDuration: 0.2, thenDragTo: target, withVelocity: .slow, thenHoldForDuration: 0.2)
            XCTAssertEqual(window.frame.height, height, accuracy: 3)
        }
    }

    func testWindowResizePreview() {
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true, awaitDailyEditor: false)
        let window = app.windows["Doompile"]
        XCTAssertTrue(window.waitForExistence(timeout: 8))
        let wide = window.frame.width
        XCTAssertGreaterThanOrEqual(wide, 900)
        let compact: CGFloat = 600
        func resize(to width: CGFloat) { Self.resizeWindow(window, to: width) }
        // The app saves the frame across launches. Never leave a compact
        // sidebar in front of the next case's empty-state checks.
        addTeardownBlock {
            if window.exists && window.frame.width < 900 { resize(to: wide) }
        }
        let draft = "Список\nБилеты"
        let field = control("daily-composer")
        tapControl("daily-composer")
        enter(draft, in: field)
        assertInput("daily-composer", equals: draft)
        tapControl("expand-draft")
        assertDocument(draft)
        resize(to: compact)
        require(control("create-draft-note"), "local draft in a narrow window")
        assertHidden("desktop-toggle-sidebar")
        assertDocument(draft)
        enter("!", in: document())
        assertDocument(draft + "!")
        capture("preview-window-draft-narrow-light")
        resize(to: wide)
        assertHidden("desktop-toggle-sidebar")
        assertDocument(draft + "!")
        capture("preview-window-draft-wide-light")
        app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        assertInput("daily-composer", equals: draft + "!")
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'daily-capture-'")).count, 0)
        tapControl("expand-draft")
        assertDocument(draft + "!")
        tapControl("create-draft-note")
        assertDocument(draft + "!")
        waitForSaved()

        let query = "Билеты"
        tapControl("desktop-search-input")
        enter(query, in: control("desktop-search-input"))
        assertInput("desktop-search-input", equals: query)
        require(control("desktop-close-search"), "wide search")
        resize(to: compact)
        assertInput("desktop-search-input", equals: query)
        require(control("desktop-close-search"), "narrow search")
        capture("preview-window-search-narrow-light")
        resize(to: wide)
        assertInput("desktop-search-input", equals: query)
        require(control("desktop-close-search"), "search returned to the sidebar")
        capture("preview-window-search-wide-light")
        tapControl("desktop-close-search")
        assertHidden("desktop-close-search")
        assertDocument(draft + "!")
        capture("preview-window-document-return-light")
    }
#endif

    /// Keep the finger down through the visible menu, then move without
    /// releasing. Both the initial menu and handoff are visible on video.
    func testTreeDragPreview() {
#if os(iOS)
        // 50952102635 reached the link at 72 s, cleanup ended at 141 s.
        executionTimeAllowance = 180
#endif
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("nav-notes")
        func row(_ title: String) -> XCUIElement {
            app.buttons.matching(NSPredicate(format: "identifier MATCHES %@ AND label == %@",
                "note-[0-9a-f-]{36}", title)).firstMatch
        }
        let project = "Север"
        let child = "Макеты"
        for title in [project, child] {
            tapControl("create-note")
            let document = requireDocument("the new note")
            document.tap()
            enter(title, in: document)
            assertDocumentValue(title, in: document)
#if os(iOS)
            tapControl("back-to-notes")
#endif
            require(row(title), "new note in tree")
        }
        let source = row(child)
        let parent = row(project)
        XCTAssertLessThan(source.frame.midY, parent.frame.midY)
        capture("preview-tree-aligned-light")
        func move(_ from: XCUIElement, _ to: XCUIElement, at y: CGFloat) {
            let start = from.coordinate(withNormalizedOffset: CGVector(dx: 0.43, dy: 0.5))
            let end = to.coordinate(withNormalizedOffset: CGVector(dx: 0.43, dy: y))
#if os(iOS)
            start.press(forDuration: 1.15, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.36)
#else
            start.click(forDuration: 0.55, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.36)
#endif
            XCTAssertFalse(control("row-move").exists)
            XCTAssertFalse(control("row-delete").exists)
        }
        move(source, parent, at: 0.88)
        let reordered = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            source.frame.midY > parent.frame.midY && abs(source.frame.minX - parent.frame.minX) < 1
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [reordered], timeout: 7), .completed, "lower edge reorders siblings")
        capture("preview-tree-reordered-light")
        move(source, parent, at: 0.5)
        let nested = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            source.frame.minX > parent.frame.minX + 8
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [nested], timeout: 7), .completed, "center nests the note")
        capture("preview-tree-nested-light")
#if os(iOS)
        source.press(forDuration: 1.35)
        XCTAssertFalse(control("note-more").exists, "lifting after a hold must not open the document")
#else
        let action = control("actions-" + String(source.identifier.dropFirst("note-".count)))
        source.hover()
        require(action, "desktop action for a child")
        action.tap()
#endif
        require(control("row-move"), "stationary hold or menu opens actions")
        capture("preview-tree-menu-light")
        tapControl("row-move")
        tapControl("move-root")
        let atRoot = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            source.frame.midY < parent.frame.midY && abs(source.frame.minX - parent.frame.minX) < 1
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [atRoot], timeout: 7), .completed)
#if os(iOS) && targetEnvironment(simulator)
        // Calendar and People use the same persistent note ID. Test the
        // real scheme with the same isolated store after a cold launch.
        let id = String(source.identifier.dropFirst("note-".count))
        guard UUID(uuidString: id) != nil, let url = URL(string: "doompile://notes/" + id) else {
            return XCTFail("Missing note identity after a move")
        }
        tapControl("nav-daily")
        require(control("daily-composer"), "Inbox before the link")
        // XCUIApplication.open launches a new process. Reusing the setup
        // arguments would delete the very note the URL needs to resolve.
        app.terminate()
        app.launchArguments.removeAll { $0 == "--doompile-reset" }
        app.open(url)
        require(control("back-to-notes"), "the document opened by the system URL", timeout: 40)
        assertDocument(child)
        capture("preview-note-deeplink-light")
#endif
    }

    /// Exercise the ordinary slash menu, the board inside the real WebView
    /// and the task page it links to. No seeded notes or network fixtures.
    func testTicketPreview() {
#if os(iOS)
        // 51846491321 completed the interaction at 109 s and the same-owner
        // cleanup at 156 s. Include both in the existing 180 s job limit.
        executionTimeAllowance = 180
#endif
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("nav-notes")
        tapControl("create-note")
        let field = requireDocument("the ticket's parent note")
        field.tap()
        let title = "Запуск"
        enter(title + "\n/kanban", in: field)
        let insert = command("Доска задач")
        require(insert, "the slash menu's board action")
        insert.tap()
        let name = command("Новая задача · К выполнению")
        require(name, "the empty board focuses its first input")
        name.tap()
        let subject = "Согласовать бюджет"
        enter(subject, in: name)
        let save = command("Сохранить задачу")
        require(save, "the board's add action")
        save.tap()
        let open = command("Открыть задачу " + subject)
        require(open, "the new inline card")
#if os(iOS)
        let keyboard = app.keyboards.firstMatch
        let closed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !keyboard.exists }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [closed], timeout: 8), .completed, "Saving must return the full board to the user")
#endif
        waitForSaved()
        capture("preview-inline-board-light")
        open.tap()
        require(control("task-activity-tab"), "the card's own task page")
        capture("preview-ticket-light")
        tapControl("task-activity-tab")
        let activity = control("activity-input")
        require(activity, "a separate log composer")
        activity.tap()
        let question = "Какой срок?"
        enter(question, in: activity)
#if os(macOS)
        let filled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", question),
                                               object: activity)
        XCTAssertEqual(XCTWaiter.wait(for: [filled], timeout: 8), .completed, "Pasting text into the comment field")
        NSPasteboard.general.clearContents()
        XCTAssertTrue(NSPasteboard.general.setData(app.screenshot().pngRepresentation, forType: .png))
        app.typeKey("v", modifierFlags: .command)
        require(app.buttons.matching(NSPredicate(format: "label == %@", "Убрать Изображение.jpg")).firstMatch, "a pasted image in the comment draft")
        capture("preview-comment-draft-light")
#endif
        tapControl("activity-send")
        func requirePosted(_ description: String) {
#if os(macOS)
            // AppKit exposes a selectable answer as a read-only TextView.
            // Verify its displayed value independently of the editable draft.
            let posted = app.textViews.matching(NSPredicate(
                format: "value == %@ AND identifier != %@", question, "activity-input"
            )).firstMatch
            XCTAssertTrue(posted.waitForExistence(timeout: 15), description)
            XCTAssertTrue(posted.frame.intersects(app.windows.firstMatch.frame), description)
            XCTAssertEqual(posted.value as? String, question)
#else
            let posted = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", question)).firstMatch
            require(posted, description)
#endif
        }
        requirePosted("the question in the ticket")
#if os(macOS)
        require(app.buttons.matching(NSPredicate(format: "label == %@", "Скачать Изображение.jpg")).firstMatch, "the attachment in the saved log")
#endif
        waitForSaved()
        capture("preview-activity-light")
        tapControl("task-body-tab")
        _ = requireDocument("the task note after commenting")
        XCTAssertFalse(command(question).exists, "A comment must never replace the note text")
        tapControl("task-activity-tab")
        requirePosted("the comment after changing tabs")
#if os(macOS)
        tapControl("task-body-tab")
        let body = requireDocument("the editable task body")
        body.tap()
        app.typeKey(.downArrow, modifierFlags: .command)
        app.typeKey(.return, modifierFlags: [])
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("budget-\(UUID().uuidString.prefix(6)).csv")
        defer {
            pasteboard.clearContents()
            try? FileManager.default.removeItem(at: file)
        }
        do {
            try Data("month,total\nMarch,5000\n".utf8).write(to: file)
        } catch { XCTFail("Could not prepare the isolated clipboard fixture"); return }
        XCTAssertTrue(pasteboard.writeObjects([file as NSURL]))
        app.typeKey("v", modifierFlags: .command)
        require(command("Скачать " + file.lastPathComponent), "the pasted Finder file")
        waitForSaved()
        capture("preview-ticket-file-light")
        pasteboard.clearContents()
        XCTAssertTrue(pasteboard.setData(app.screenshot().pngRepresentation, forType: .png))
        app.typeKey("v", modifierFlags: .command)
        require(command("Подпись к фото"), "the pasted screenshot")
        waitForSaved()
        capture("preview-ticket-image-light")
#endif
    }

    func testBoardPreview() {
#if os(iOS)
        // 50952102635 reached the restored card at 121 s. The remaining
        // pass now includes the list, delete, trash and a restore.
        executionTimeAllowance = 240
#endif
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("nav-tasks")
        tapControl("tasks-view-board")
        require(control("board-add-todo"), "empty board")
        capture("preview-board-empty-light")
        tapControl("board-add-todo")
        let text = "Согласовать бюджет"
        let input = control("task-title")
        require(input, "task title")
        input.tap()
        enter(text, in: input)
        assertInput("task-title", equals: text)
        tapControl("save-task")
        let card = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                                                    "board-task-", text)).firstMatch
        require(card, "task on the board")
        capture("preview-board-todo-light")
        let start = card.coordinate(withNormalizedOffset: CGVector(dx: 0.32, dy: 0.55))
#if os(iOS)
        // The next column peeks out at the right. Hold at the edge until
        // the next column has scrolled into reach, then release the card.
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.90, dy: 0.48))
        start.press(forDuration: 1.15, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.18)
#else
        // NSScrollView does not expose the React testID to XCTest. Locate
        // the column by its accessible add control and drop inside its body.
        let next = control("board-add-doing")
        require(next, "add control for the middle column")
        let end = next.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .withOffset(CGVector(dx: -72, dy: 80))
        start.click(forDuration: 0.52, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.24)
#endif
#if os(iOS)
        let moved = app.buttons.matching(NSPredicate(format: "identifier == %@ AND label == %@",
            "jump-doing", "В работе, 1")).firstMatch
        XCTAssertTrue(moved.waitForExistence(timeout: 8), "Drop persisted the in-progress status")
#else
        let moved = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            card.exists && card.frame.minX > self.control("board-add-todo").frame.maxX && card.frame.midX < next.frame.minX
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [moved], timeout: 8), .completed, "Drop moved card into the middle column")
#endif
        XCTAssertFalse(control("save-task").exists)
        capture("preview-board-doing-light")
        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        tapControl("nav-tasks")
        require(control("board-add-todo"), "local board preference after relaunch")
#if os(iOS)
        tapControl("jump-doing")
#endif
        require(card, "saved card in dark mode")
        capture("preview-board-restored-dark")
#if os(iOS)
        let columnX = card.frame.midX
        card.tap()
        require(control("task-body-tab"), "the card's document")
        swipeBack()
        require(card, "the original board column after returning from the task")
        XCTAssertEqual(card.frame.midX, columnX, accuracy: 3)
        capture("preview-back-board-dark")
        card.press(forDuration: 1.2)
#else
        card.rightClick()
#endif
        require(control("row-delete"), "actions on the card without opening it")
        XCTAssertFalse(control("save-task").exists)
        capture("preview-board-card-actions-dark")
#if os(iOS)
        app.buttons["Закрыть"].firstMatch.tap()
#else
        app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        assertHidden("row-delete")
#endif
        tapControl("tasks-view-list")
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                                                    "open-task-", text)).firstMatch
        require(row, "the same task on the list")
        let status = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@ AND label CONTAINS %@",
                                                      "edit-task-", text, "В работе")).firstMatch
        require(status, "the saved status on the list")
        capture("preview-board-list-dark")
#if os(iOS)
        row.press(forDuration: 1.2)
        require(control("row-delete"), "the list offers the same delete action")
        XCTAssertFalse(control("note-more").exists)
        capture("preview-list-task-actions-dark")
        app.buttons["Закрыть"].firstMatch.tap()
        let trailing = row.coordinate(withNormalizedOffset: CGVector(dx: 0.84, dy: 0.5))
        trailing.press(forDuration: 0.08, thenDragTo: trailing.withOffset(CGVector(dx: -158, dy: 3)),
                       withVelocity: .slow, thenHoldForDuration: 0.24)
        let remove = control("swipe-left")
        require(remove, "a full left swipe reveals deletion without executing")
        XCTAssertEqual(remove.label, "Удалить")
        XCTAssertFalse(control("confirm-delete-note").exists)
        XCTAssertGreaterThan(remove.frame.midX, app.frame.midX)
        capture("preview-list-task-delete-dark")
        remove.tap()
#else
        row.rightClick()
        require(control("row-delete"), "the same actions on the task row")
        capture("preview-list-task-actions-dark")
        tapControl("row-delete")
#endif
        require(control("confirm-delete-note"), "deletion always takes a separate tap")
        capture("preview-list-task-confirm-dark")
        tapControl("confirm-delete-note")
        restoreFromTrash(text, sample: "preview-list-task-trash-dark")
        tapControl("nav-tasks")
        require(status, "restoring from trash preserves the status")
        capture("preview-list-task-restored-dark")
    }

    /// One empty review account. Simulator exercises EventKit only in its
    /// own temporary local calendar. macOS uses the isolated review adapter.
    func testCalendarPreview() {
#if os(iOS) && !targetEnvironment(simulator)
        return
#else
#if os(iOS)
        // 178.5 s including the system prompt and cleanup on 50950454211.
        executionTimeAllowance = 240
#endif
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true, awaitDailyEditor: false, calendar: true)
        let day = dayKey()
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'event-'"))
        XCTAssertEqual(rows.count, 0)
        func reveal(_ id: String) {
            let item = control(id)
            XCTAssertTrue(item.waitForExistence(timeout: 12))
            let scroller = app.scrollViews.containing(.button, identifier: id).firstMatch
            for _ in 0..<4 {
                if item.isHittable { break }
#if os(macOS)
                scroller.scroll(byDeltaX: 0, deltaY: -180)
#else
                scroller.swipeUp(velocity: .slow)
#endif
            }
            tapControl(id)
        }
        func settings() {
#if os(macOS)
            tapControl("nav-profile")
#else
            let search = control("nav-search")
            require(search, "profile via the navigation bar")
            search.press(forDuration: 0.9)
#endif
            reveal("calendar-settings")
        }
        func closeSheet() {
            let close = app.buttons["Закрыть"].firstMatch
            require(close, "dismiss calendar details")
            close.tap()
        }
        func backToDaily() {
#if os(macOS)
            tapControl("nav-daily")
#else
            tapControl("back-to-notes")
#endif
        }

        settings()
        require(control("calendar-connect"), "the opt-in explanation before requesting access")
        capture("preview-calendar-connect-light")
        tapControl("calendar-connect")
#if targetEnvironment(simulator)
        // A fresh Simulator took over 8 seconds to display the populated
        // EventKit prompt. Stop waiting early when access is already granted.
        let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        let target = control("calendar-target-0")
        let deadline = Date().addingTimeInterval(24)
        while Date() < deadline && !alert.exists && !target.exists {
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        if alert.exists {
            // The preview of upcoming appointments updates under the alert
            // while it appears. Only the title identifies this permission.
            let text = alert.label
            guard text.localizedCaseInsensitiveContains("Doompile"),
                  text.localizedCaseInsensitiveContains("calendar") || text.localizedCaseInsensitiveContains("календар") else {
                return XCTFail("Unexpected permission request during calendar preview")
            }
            let grant = alert.buttons.matching(NSPredicate(format:
                "label BEGINSWITH[c] %@ OR label CONTAINS[c] %@",
                "Allow Full Access", "полный доступ")).firstMatch
            XCTAssertTrue(grant.waitForExistence(timeout: 5))
            grant.tap()
        }
#endif
        tapControl("calendar-target-0")
        require(control("calendar-titles"), "the optional meeting name sharing preference")
        capture("preview-calendar-target-light")
        closeSheet()
        tapControl("nav-daily")
        let fixture = rows.matching(NSPredicate(format: "label CONTAINS %@", "Планёрка")).firstMatch
        require(fixture, "the only external appointment")
        XCTAssertEqual(rows.count, 1)
        capture("preview-calendar-incoming-light")
        fixture.tap()
        require(control("calendar-add-note"), "explicit note creation for an external event")
        capture("preview-calendar-details-light")
        tapControl("calendar-add-note")
        requireDocument("the new, editable meeting note")
        backToDaily()
        require(fixture, "the calendar slot retained after taking notes")
        XCTAssertEqual(rows.count, 1)
        fixture.tap()
        require(control("calendar-open-note"), "the same attached note")
        closeSheet()

        let title = "Обсуждение"
        tapControl("add-meeting-" + day)
        tapControl("meeting-title")
        enter(title, in: control("meeting-title"))
        assertInput("meeting-title", equals: title)
#if os(iOS)
        control("meeting-title").typeText("\n")
#endif
        tapControl("meeting-now")
        tapControl("meeting-save")
        tapControl("edit-event")
        let duration = app.buttons["15 мин"].firstMatch
        require(duration, "update the exported meeting in place")
        duration.tap()
        tapControl("meeting-save")
        require(control("edit-event"), "the updated meeting")
        backToDaily()
        let local = rows.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        require(local, "the local meeting, with no second slot for its export")
        let localID = local.identifier
        XCTAssertEqual(rows.count, 2)
        settings()
        // The Simulator adapter verifies EventKit's saved description has
        // the precise note and meeting URL before acknowledging the write.
        let confirmedTarget = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ AND label CONTAINS %@", "calendar-target-0", "Встреча добавлена в календарь"
        )).firstMatch
        XCTAssertTrue(confirmedTarget.waitForExistence(timeout: 12), "confirmation on the selected calendar after writing")
        capture("preview-calendar-saved-light")
        reveal("calendar-disconnect")
        require(control("calendar-connect"), "the disconnected state")
        closeSheet()
        tapControl("nav-daily")
        // On Mac, tapping the tab can return before Daily is mounted.
        require(app.buttons[localID], "the same local meeting after disconnecting")
        XCTAssertFalse(fixture.exists)
        XCTAssertEqual(rows.count, 1, "The local meeting remains after disconnecting")
        capture("preview-calendar-disconnected-light")
#endif
    }

    /// Exercise the address book only on the isolated review Simulator.
    /// No fixture is written to Contacts. The person belongs to this test's
    /// disposable notes account and must remain usable with access disabled.
    func testPeoplePreview() {
#if os(iOS)
        // 168.8 s through the alias lookup and cleanup on 50950454211.
        executionTimeAllowance = 240
#endif
        let name = "Elena Preview"
        let duplicate = "Helen Studio"
        let alias = "samplepath"
        resetWorkspaceAfterTest = true
        func fill(_ identifier: String, _ text: String) {
            let field = control(identifier)
            require(field, identifier)
            field.tap()
            enter(text, in: field)
            assertInput(identifier, equals: text)
        }
        func closeSheet() {
            let close = app.buttons["Закрыть"].firstMatch
            require(close, "the current sheet's close button")
            close.tap()
        }
        func directory(_ theme: String) {
            tapControl("nav-notes")
            require(control("create-note"), "notes header")
            XCTAssertFalse(control("people-button").exists)
            XCTAssertFalse(app.buttons.matching(NSPredicate(
                format: "identifier BEGINSWITH 'note-' AND label == %@", name)).firstMatch.exists)
#if os(iOS)
            let search = control("nav-search")
            require(search, "long press for preferences")
            search.press(forDuration: 0.9)
#else
            tapControl("nav-profile")
#endif
            require(control("people-button"), "directory in settings")
            capture("preview-people-settings-" + theme)
            tapControl("people-button")
        }
#if os(iOS) && targetEnvironment(simulator)
        app.launchEnvironment["DOOMPILE_REVIEW_STORAGE_KEY"] =
            "doompile:v2:https://preview.invalid:contacts:" + UUID().uuidString.lowercased()
#endif
        launch(dark: false, reset: true, awaitDailyEditor: false)
        directory("light")
#if os(iOS) && targetEnvironment(simulator)
        // A pre-existing OS grant covered local lookups only. The setting
        // defaults to on, but names must wait for account confirmation.
        XCTAssertTrue(control("contacts-confirm").waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons[name].exists)
        capture("preview-people-confirm-light")
        tapControl("contacts-confirm")
        let index = control("contacts-index-ready")
        XCTAssertTrue(index.waitForExistence(timeout: 15), "A permitted CNContactStore query must finish")
        XCTAssertTrue(app.buttons[name].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons[duplicate].exists)
        capture("preview-people-synced-light")
        closeSheet()
        tapControl("settings-contacts")
        let toggle = control("contacts-toggle")
        XCTAssertTrue(toggle.waitForExistence(timeout: 12))
        if !toggle.isHittable { app.swipeUp() }
        XCTAssertTrue(control("contacts-granted").waitForExistence(timeout: 10))
        capture("preview-contacts-settings-light")
        tapControl("contacts-toggle")
        XCTAssertTrue(control("contacts-off").waitForExistence(timeout: 10))
        closeSheet()
        tapControl("people-button")
        XCTAssertFalse(index.exists)
        fill("person-search", name)
        let imported = app.buttons[name]
        require(imported, "the imported note with Contacts switched off")
        imported.tap()
#else
        fill("person-search", duplicate)
        tapControl("person-create")
        assertDocument(duplicate)
        tapControl("nav-profile")
        tapControl("people-button")
        fill("person-search", name)
        tapControl("person-create")
#endif
        assertDocument(name)
        tapControl("person-card")
        tapControl("person-add-alias")
        fill("person-alias-value", alias)
        capture("preview-person-alias-light")
        tapControl("person-save-alias")
        tapControl("person-merge")
        // On Mac a background tab also has the duplicate's title.
        let other = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH 'person-select-' AND label == %@", duplicate)).firstMatch
        require(other, "another person's note")
        other.tap()
        XCTAssertTrue(control("person-confirm-merge").waitForExistence(timeout: 12))
        capture("preview-person-merge-light")
        tapControl("person-confirm-merge")
        require(control("person-copy-link"), "the merged person's card")
        capture("preview-person-card-light")
        tapControl("person-copy-link")
        require(command("Изменить свойство Другое имя 2"), "the duplicate title stored as another alias")
#if os(macOS)
        let copied = NSPasteboard.general.string(forType: .string) ?? ""
        XCTAssertTrue(copied.hasPrefix("doompile://notes/"))
        XCTAssertNotNil(UUID(uuidString: String(copied.dropFirst("doompile://notes/".count))))
#endif
        waitForSaved()
        capture("preview-person-note-light")
        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        directory("dark")
        fill("person-search", alias)
        // A broad predicate over the keyboard and the app took 13.4 s
        // for one snapshot. Query the exact accessible name of this row.
        let result = app.buttons[name + ", " + alias]
        require(result, "a saved person found by alias after relaunch", timeout: 35)
        XCTAssertTrue(result.identifier.hasPrefix("person-select-"))
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'person-select-'")).count, 1)
        XCTAssertFalse(control("contacts-index-ready").exists)
        capture("preview-person-search-dark")
        result.tap()
        require(command("Изменить свойство Другое имя"), "the saved alias after relaunch", timeout: 45)
        XCTAssertTrue(command("Изменить свойство Другое имя 2").exists)
        capture("preview-person-note-dark")
    }

    func testTaskSearchPreview() {
#if os(iOS)
        // 50952144977 took 180.5 s including the reset after both
        // tasks, search, a theme change and a cold launch.
        executionTimeAllowance = 240
#endif
        func saveTask() {
            // After typing, three separate AX lookups consumed the entire
            // 15 s wait before the first tap (50575875890, 50579138706).
            // Resolve an enabled button and its hit point in one query.
            let save = app.buttons.matching(NSPredicate(
                format: "identifier == %@ AND enabled == true", "save-task")).firstMatch
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                save.isHittable
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 15), .completed,
                           "Preview did not expose the enabled task save button")
            XCTAssertFalse(control("redbox-error").exists, "React Native reported an error")
            save.tap()
        }

        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("nav-tasks")
        tapControl("new-task")
        let phrase = "Проверить маршрут"
        let field = control("task-title")
        require(field, "task input")
        field.tap()
        enter(phrase, in: field)
        assertInput("task-title", equals: phrase)
        capture("preview-task-sheet-light")
        saveTask()
        let task = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", phrase)).firstMatch
        require(task, "the standalone task in the unfiltered list")
        capture("preview-tasks-light")
        tapControl("new-task")
        tapControl("task-title")
        enter("Купить билеты", in: field)
        assertInput("task-title", equals: "Купить билеты")
        saveTask()
        tapControl("task-filters")
        tapControl("tasks-by-note")
        require(task, "the first task grouped without a source note")
        require(control("task-group-standalone"), "standalone tasks must not be filed into today")
        capture("preview-tasks-group-light")
        task.tap()
        tapControl("tasks-done")
        require(task, "the completed task")
        capture("preview-completed-light")
        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
#if os(macOS)
        let search = "desktop-search-input"
        app.typeKey("k", modifierFlags: .command)
#else
        let search = "search-input"
        tapControl("nav-search")
#endif
        tapControl(search)
        enter("маршрут", in: control(search))
        assertInput(search, equals: "маршрут")
        let result = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "result-")).firstMatch
        require(result, "the task page found by its own title")
        capture("preview-search-results-dark")
        result.tap()
        requireDocument("the original document from search")
        require(control("task-properties-edit"), "editable status and deadline in the task document")
        capture("preview-search-original-dark")
#if os(iOS)
        swipeBack()
        require(result, "the same search result after returning from the task")
        assertInput(search, equals: "маршрут")
        capture("preview-back-results-dark")
        swipeBack()
        require(control("daily-composer"), "Daily after leaving the restored search")
#endif
        app.terminate()
        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("nav-tasks")
        require(control("new-task"), "empty task list after cleanup")
        XCTAssertFalse(task.exists)
    }

#if os(iOS)
    // iOS 26 routes touches through the grid, so isHittable on its images
    // stays false. See 49057385082 (Photos) and 49058029001 (PHPicker).
    // Only tap a complete cell using its live frame in the foreground app.
    private func photoCenter(_ picture: XCUIElement, in application: XCUIApplication,
                             timeout: TimeInterval) -> XCUICoordinate? {
        let visible = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard application.state == .runningForeground, picture.exists else { return false }
            let bounds = picture.frame
            return bounds.width > 40 && bounds.height > 40 && application.frame.contains(bounds)
        }, object: nil)
        guard XCTWaiter.wait(for: [visible], timeout: timeout) == .completed else { return nil }
        let bounds = picture.frame
        let host = application.frame
        return application.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(
            dx: bounds.midX - host.minX, dy: bounds.midY - host.minY))
    }

    func testSharePreview() {
        // The first Photos launch took 68 s before share selection in 49053046210.
        executionTimeAllowance = 180
        let id = UUID().uuidString.lowercased()
        app.launchEnvironment["DOOMPILE_REVIEW_STORAGE_KEY"] = "doompile:v2:https://preview.invalid:share:" + id
        launch(dark: false, reset: true, awaitDailyEditor: false)
        let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
        func screen(_ name: String) {
            let item = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            item.name = "preview-share-" + name
            item.lifetime = .keepAlways
            add(item)
        }
        defer { photos.terminate() }
        func diagnosePhotos() {
            screen("failure")
            if photos.state == .runningForeground {
                let diagnostic = XCTAttachment(string: photos.debugDescription)
                diagnostic.name = "preview-share-accessibility"
                diagnostic.lifetime = .keepAlways
                add(diagnostic)
            }
        }
        // Photos is now in front. Querying the host's accessibility tree here
        // can bring Doompile back to the foreground before the extension opens.
        func visible(_ element: XCUIElement, _ description: String, line: UInt = #line) -> Bool {
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                element.exists && element.isEnabled && element.isHittable
            }, object: nil)
            guard XCTWaiter.wait(for: [ready], timeout: 15) == .completed else {
                diagnosePhotos()
                XCTFail("Photos did not expose " + description, line: line)
                return false
            }
            return true
        }
        photos.activate()
        // The first launch of Photos may cover the whole grid with ITS
        // notifications prompt. Decline only this prompt on the test device.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        func dismissPhotosPrompt(_ timeout: TimeInterval) {
            let alert = springboard.alerts.firstMatch
            let title = NSPredicate(format: "label CONTAINS[c] 'Photos' OR label CONTAINS[c] 'Фото'")
            if alert.waitForExistence(timeout: timeout),
               alert.label.contains("Photos") || alert.label.contains("Фото")
                   || alert.staticTexts.matching(title).firstMatch.exists {
                let decline = alert.buttons.matching(NSPredicate(format:
                    "label IN %@", ["Don’t Allow", "Don't Allow", "Не разрешать"])).firstMatch
                if decline.exists && decline.isHittable { decline.tap() }
            }
        }
        dismissPhotosPrompt(4)
        let next = photos.buttons.matching(NSPredicate(format: "label IN %@", ["Continue", "Продолжить"])).firstMatch
        if next.waitForExistence(timeout: 3), next.isHittable { next.tap() }
        dismissPhotosPrompt(2)
        let library = photos.buttons.matching(NSPredicate(format: "label IN %@", ["Library", "Медиатека"])).firstMatch
        if library.exists && library.isHittable { library.tap() }
        // The iOS 26 AX tree in 49055042812 exposes the assets as images.
        // "photo.fill..." is a tab icon, and the group spans the entire grid.
        let grid = photos.images.matching(identifier: "PXGGridLayout-Info")
        let first = grid.firstMatch
        let picture: XCUIElement
        if first.waitForExistence(timeout: 8) {
            // The test fixture is the latest asset in this disposable library.
            picture = grid.allElementsBoundByIndex.last ?? first
        } else {
            picture = photos.collectionViews.cells.firstMatch
        }
        // A slow first launch may expose the grid before What's New appears.
        // Photos keeps the assets in AX even when the introduction covers them.
        func clearIntroduction() -> Bool {
            guard next.exists && next.isHittable else { return false }
            next.tap()
            dismissPhotosPrompt(2)
            return true
        }
        _ = clearIntroduction()
        guard let point = photoCenter(picture, in: photos, timeout: 12) else {
            diagnosePhotos()
            XCTFail("No complete photo inside the system library")
            return
        }
        _ = clearIntroduction()
        screen("library")
        point.tap()
        let share = photos.buttons.matching(NSPredicate(format:
            "identifier == 'Share' OR label BEGINSWITH 'Share' OR label BEGINSWITH 'Поделиться'")).firstMatch
        if !share.waitForExistence(timeout: 3), clearIntroduction(),
           !share.waitForExistence(timeout: 2), let retry = photoCenter(picture, in: photos, timeout: 5) {
            retry.tap()
        }
        guard visible(share, "the Photos share button") else { return }
        screen("selected")
        share.tap()
        let apps = photos.descendants(matching: .any)
        let target = apps.matching(NSPredicate(format: "label == 'Doompile' OR identifier == 'app.doompile.share'")).firstMatch
        let more = photos.buttons.matching(NSPredicate(format: "label IN %@", ["More", "Ещё", "Еще"])).firstMatch
        _ = target.waitForExistence(timeout: 5)
        screen("activities")
        if !target.exists || !target.isHittable {
            if more.exists && more.isHittable { more.tap() }
            else {
                // Scroll the horizontal app row, not the actions underneath.
                let anchor = photos.descendants(matching: .any).matching(NSPredicate(format: "label IN %@",
                    ["AirDrop", "Messages", "Сообщения", "Mail", "Почта"])).firstMatch
                if anchor.exists {
                    let y = anchor.frame.midY / photos.frame.height
                    let from = photos.coordinate(withNormalizedOffset: CGVector(dx: 0.88, dy: y))
                    let to = photos.coordinate(withNormalizedOffset: CGVector(dx: 0.06, dy: y))
                    for _ in 0..<4 {
                        from.press(forDuration: 0.06, thenDragTo: to)
                        if target.exists && target.isHittable { break }
                        if more.exists && more.isHittable { more.tap(); break }
                    }
                }
            }
        }
        guard visible(target, "Doompile in the iOS share sheet") else { return }
        target.tap()
        let save = apps.matching(identifier: "share-save").firstMatch
        guard visible(save, "the active destination and decoded image") else { return }
        screen("extension")
        let caption = apps.matching(identifier: "share-text").firstMatch
        guard visible(caption, "the optional caption") else { return }
        caption.tap()
        // The system can show its first-use keyboard sheet in Photos too.
        let introduction = photos.staticTexts.matching(NSPredicate(
            format: "label CONTAINS[c] %@ OR (label CONTAINS[c] %@ AND label CONTAINS[c] %@)",
            "Speed up your typing", "пальцем", "букв")).firstMatch
        if introduction.waitForExistence(timeout: 5) {
            guard visible(next, "the keyboard introduction Continue button") else { return }
            next.tap()
        }
        guard visible(save, "Save while entering a caption") else { return }
        screen("keyboard")
        save.tap()
        let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !save.exists }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 12), .completed)
        app.activate()
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'daily-capture-'"))
        require(rows.firstMatch, "a photo shared by Photos")
        XCTAssertEqual(rows.count, 1)
        screen("inbox")
        // Daily on iOS has no document toolbar. Confirm the local save in
        // settings before killing the app and checking the retained photo.
        control("nav-search").press(forDuration: 0.9)
        require(control("settings-appearance"), "settings from Daily")
        let stored = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ AND label CONTAINS %@", "profile-save-status", "Сохранено на устройстве")).firstMatch
        XCTAssertTrue(stored.waitForExistence(timeout: 8), "Photo must be durable before relaunch")
        screen("saved")
        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        require(rows.firstMatch, "the shared photo after relaunch")
        XCTAssertEqual(rows.count, 1)
        rows.firstMatch.tap()
        require(control("promote-capture"), "the shared photo can become an ordinary note")
        screen("retained-dark")
        app.terminate()
        launch(dark: false, reset: true, awaitDailyEditor: false)
        XCTAssertEqual(rows.count, 0)
    }
#endif

#if os(macOS)
    func testClipboardPreview() {
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("nav-notes")
        app.typeKey("n", modifierFlags: .command)
        let field = control("daily-composer")
        require(field, "Daily after the quick capture shortcut")
        let first = "Путь к озеру"
        let second = "Снимок карты"
        enter(first, in: field)
        assertInput("daily-composer", equals: first)
        app.typeKey(.return, modifierFlags: [])
        enter(second, in: field)
        let caption = first + "\n" + second
        assertInput("daily-composer", equals: caption)
        let board = NSPasteboard.general
        board.clearContents()
        defer { board.clearContents() }
        XCTAssertTrue(board.setData(app.screenshot().pngRepresentation, forType: .png))
        app.typeKey("v", modifierFlags: .command)
        require(control("discard-photo"), "the pasted screenshot can be removed")
        require(control("send-capture"), "sending a screenshot with a caption")
        assertInput("daily-composer", equals: caption)
        capture("preview-paste-caption-light")
        app.typeKey(.return, modifierFlags: .command)
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'daily-capture-'"))
        require(rows.firstMatch, "a message saved using Command-Return")
        XCTAssertEqual(rows.count, 1)
        XCTAssertEqual(normalized(rows.firstMatch.label), normalized(caption))
        assertHidden("discard-photo")
        waitForSaved()
        capture("preview-paste-sent-light")
        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        require(rows.firstMatch, "the only photo after restart")
        XCTAssertEqual(rows.count, 1)
        rows.firstMatch.tap()
        require(control("promote-capture"), "the pasted picture can become an ordinary note")
        capture("preview-paste-retained-dark")
    }
#endif

#if os(iOS)
    // Run after testPhotoPreview so the shorter case pays the cold PHPicker
    // startup cost. Each test still resets the app and seeds its own drafts.
    func testPhotoRecoveryPreview() {
        // In 50976574522 the first usable PHPicker arrived at 124 s.
        // Leave time for both cancellation paths and the final two sends.
        executionTimeAllowance = 300
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true, awaitDailyEditor: false)
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'daily-capture-'"))
        let yesterday = dayKey(-1)
        let composer = control("daily-composer")
        let draft = "Список\nБилеты"
        let cell = app.images.matching(identifier: "PXGGridLayout-Info").firstMatch
        // The app underneath and the privacy tip each have another close
        // button. Target PHPicker's own control by identifier.
        let close = app.buttons.matching(identifier: "Cancel").firstMatch
        // After closing PHPicker a broad descendant lookup took over 15 s
        // on the returning AX tree in 50701461976. Keep all readiness checks.
        let options = app.buttons["capture-options"]
        func pick(alreadyReady: Bool = false) {
            if !alreadyReady { require(options, "the capture options") }
            options.tap()
            tapControl("pick-photo")
        }
        func cancelled() {
            let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !close.exists }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 12), .completed, "PHPicker must really disappear")
            require(options, "the photo chooser was released")
            XCTAssertFalse(control("cancel-photo").exists)
            XCTAssertFalse(control("draft-photo").exists)
            XCTAssertEqual(rows.count, 0)
            assertNativeDraftValue("daily-composer", equals: draft, "Cancelling preserves the draft")
        }
        XCTAssertFalse(control("quick-photo").exists)
        let today = control("date-" + dayKey())
        require(today, "the current date before changing days")
        let center = today.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        center.press(forDuration: 0.06, thenDragTo: center.withOffset(CGVector(dx: today.frame.width, dy: 3)),
                     withVelocity: .slow, thenHoldForDuration: 0.2)
        let selected = control("date-" + yesterday)
        let browsed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            selected.exists && abs(selected.frame.midX - self.app.frame.midX) <= 3 &&
                today.isSelected && !selected.isSelected
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [browsed], timeout: 8), .completed, "Browsing keeps today selected")
        XCTAssertTrue(control("daily-open-note-" + dayKey()).exists)
        selected.tap()
        require(control("daily-open-note-" + yesterday), "yesterday after an explicit choice")
        XCTAssertTrue(selected.isSelected)
        XCTAssertEqual(selected.frame.midX, app.frame.midX, accuracy: 3)
        capture("preview-picker-previous-date-light")
        tapControl("daily-composer")
        enter(draft, in: composer)
        assertInput("daily-composer", equals: draft)
        pick()
        // A placeholder with a painted X preceded the real Cancel button
        // by 61 s in 50976574522. Only tap a live system control.
        require(close, "cancel in PHPicker", timeout: 80)
        close.tap()
        cancelled()
        XCTAssertGreaterThanOrEqual(composer.frame.height, 2 * 22 + 11 + 10)
        let expand = app.buttons["expand-draft"]
        let sendButton = app.buttons["send-capture"]
        XCTAssertTrue(expand.exists && sendButton.exists)
        XCTAssertGreaterThanOrEqual(expand.frame.minX, composer.frame.maxX - 0.5)
        XCTAssertEqual(expand.frame.minX, sendButton.frame.minX, accuracy: 0.5)
        XCTAssertLessThanOrEqual(expand.frame.maxY, sendButton.frame.minY)
        capture("preview-picker-cancelled-light")
        pick(alreadyReady: true)
        require(close, "a second presentation of PHPicker")
        XCUIDevice.shared.press(.home)
        app.activate()
        require(close, "the same picker after returning from the background")
        capture("preview-picker-background-return-light")
        // Drag the empty sheet margin above Cancel, outside the Photos tabs.
        let handle = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(
            dx: app.frame.width * 0.5, dy: close.frame.minY - app.frame.minY - 5))
        handle.press(forDuration: 0.08, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.92)),
                     withVelocity: .fast, thenHoldForDuration: 0.1)
        cancelled()
        capture("preview-picker-dragged-down-light")
        let shell = control("composer-shell")
        let aboveText = shell.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: shell.frame.width / 2, dy: 16))
        XCTAssertLessThan(shell.frame.minY + 16, composer.frame.minY)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        aboveText.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 8))
        assertInput("daily-composer", equals: draft)
        capture("preview-picker-caption-focused-light")
        tapControl("expand-draft")
        assertDocument(draft)
        capture("preview-picker-recovered-draft-light")
        tapControl("collapse-draft")
        assertInput("daily-composer", equals: draft)
        tapControl("send-capture")
        let sent = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in rows.count == 1 }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [sent], timeout: 10), .completed, "Send once after cancelling twice")
        capture("preview-picker-recovered-text-light")
        pick()
        guard let point = photoCenter(cell, in: app, timeout: 30) else {
            return XCTFail("No full photo after cancelling twice")
        }
        point.tap()
        let send = control("send-capture")
        require(send, "sending a photo after cancelling twice")
        send.tap()
        let added = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in rows.count == 2 }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [added], timeout: 10), .completed)
        capture("preview-picker-recovered-photo-light")
        tapControl("calendar-today")
        require(control("daily-open-note-" + dayKey()), "today after two messages yesterday")
        XCTAssertEqual(rows.count, 0)
    }
#endif

#if os(macOS)
    private func pickerFixture() throws -> URL {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("Doompile-\(UUID().uuidString).png")
        try app.screenshot().pngRepresentation.write(to: file)
        return file
    }

    private var pickerPanel: XCUIElement { app.windows.matching(identifier: "open-panel").firstMatch }

    private func pickerButton(_ identifier: String) -> XCUIElement {
        // NSOpenPanel exposes these buttons directly on the window. Searching
        // through its file browser took over 9 s in 50976599484 after selection.
        pickerPanel.children(matching: .button).matching(identifier: identifier).firstMatch
    }

    private func openPanel(_ name: String) {
        app.typeKey("p", modifierFlags: [.command, .shift])
        // The system picker is a window with its own AX identifier.
        XCTAssertTrue(pickerPanel.waitForExistence(timeout: 8))
        require(pickerButton("CancelButton"), "the open panel's own cancel button")
        XCTAssertTrue(control("cancel-photo").exists)
        capture(name)
    }

    private func selectImage(_ file: URL) {
        app.typeKey("g", modifierFlags: [.command, .shift])
        Thread.sleep(forTimeInterval: 0.6)
        NSPasteboard.general.clearContents()
        XCTAssertTrue(NSPasteboard.general.setString(file.path, forType: .string))
        app.typeKey("v", modifierFlags: .command)
        Thread.sleep(forTimeInterval: 0.7)
        app.typeKey(.return, modifierFlags: [])
        // Go to Folder can either submit or select the file. A blind
        // second Return could edit the preserved caption after dismissal.
        let open = pickerButton("OKButton")
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            !self.pickerPanel.exists || (open.exists && open.isEnabled && open.isHittable)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 15), .completed)
        if pickerPanel.exists { open.tap() }
        require(control("discard-photo"), "a decoded image from the system picker")
    }

    // With three native panel presentations in one XCTest, AX queries in
    // the file browser brought 50717651903 to 119.5s of its 120s limit.
    // Keep cancellation on its own clean workspace in the same scenario.
    func testPhotoCancellationPreview() throws {
        launch(dark: true, reset: true, awaitDailyEditor: false)
        let file = try pickerFixture()
        defer {
            try? FileManager.default.removeItem(at: file)
            NSPasteboard.general.clearContents()
        }
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "daily-capture-")).firstMatch
        XCTAssertFalse(row.exists)
        resetWorkspaceAfterTest = true
        let caption = "Список\nБилеты"
        let composer = control("daily-composer")
        tapControl("daily-composer")
        enter(caption, in: composer)
        assertInput("daily-composer", equals: caption)
        openPanel("preview-picker-escape-dark")
        app.typeKey(.escape, modifierFlags: [])
        let released = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            !self.pickerPanel.exists && !self.control("cancel-photo").exists && self.control("capture-options").exists &&
                self.control("capture-options").isEnabled
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [released], timeout: 8), .completed)
        assertInput("daily-composer", equals: caption)
        XCTAssertFalse(control("discard-photo").exists)
        XCTAssertFalse(row.exists)
        capture("preview-picker-cancelled-dark")
        openPanel("preview-picker-reopened-dark")
        selectImage(file)
        assertInput("daily-composer", equals: caption)
        capture("preview-picker-with-caption-dark")
        tapControl("send-capture")
        require(row, "one photo with the preserved caption after Escape")
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'daily-capture-'")).count, 1)
        XCTAssertEqual(normalized(row.label), normalized(caption))
        waitForSaved()
        assertHidden("discard-photo")
        require(control("quick-photo"), "the empty composer after sending")
        capture("preview-picker-caption-sent-dark")
        row.tap()
        let photo = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier MATCHES 'photo-[0-9a-f-]{36}'")).firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 10), "the sent message contains the selected photo")
        capture("preview-picker-caption-detail-dark")
    }
#endif

    func testPhotoPreview() throws {
#if os(iOS)
        // In 50976574522 the picture was in the document at 169 s and
        // the final clean launch completed at 198 s.
        executionTimeAllowance = 240
#endif
        launch(dark: false, reset: true, awaitDailyEditor: false)
#if os(macOS)
        let file = try pickerFixture()
        defer {
            try? FileManager.default.removeItem(at: file)
            NSPasteboard.general.clearContents()
        }
        openPanel("preview-system-picker-light")
        selectImage(file)
#else
        tapControl("capture-options")
        tapControl("pick-photo")
        // The workflow seeds the disposable Simulator's Photos library.
        // In the picker the newest asset comes first. The remote photos
        // grid exposes images, not collection view cells, on iOS 26.
        let cell = app.images.matching(identifier: "PXGGridLayout-Info").firstMatch
        guard let point = photoCenter(cell, in: app, timeout: 80) else {
            return XCTFail("No complete photo in the system picker")
        }
        capture("preview-system-picker-light")
        point.tap()
#endif
        require(control("send-capture"), "sending a photo without a caption")
        capture("preview-photo-draft-light")
        tapControl("send-capture")
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "daily-capture-")).firstMatch
        require(row, "saved image in the inbox")
        capture("preview-photo-message-light")
        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        require(row, "photo retained after relaunch")
        row.tap()
        require(control("promote-capture"), "continue with this image in the editor")
        capture("preview-photo-actions-dark")
        tapControl("promote-capture")
        requireDocument("converted picture note")
        waitForSaved()
        capture("preview-photo-document-dark")
        app.terminate()
        launch(dark: true, reset: true, awaitDailyEditor: false)
        XCTAssertFalse(row.exists)
    }

    /// One active input at a time. Both editors and the native keyboard are
    /// real, so the gap, the caret and the command rows can be reviewed together.
    func testDailyComposerPreview() {
#if os(iOS)
        // The cold path reached the final empty-tree assertion at 181.5s
        // on a hosted simulator. Include the same-owner reset in this case.
        executionTimeAllowance = 240
#endif
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true)
        let day = dayKey()
        let draft = "Сохранить черновик"
#if os(iOS)
        let field = app.textViews["daily-composer"]
        require(field, "an enabled Inbox input on cold launch")
        let atRest = control("composer-shell")
        require(atRest, "resting composer")
        let gap = app.frame.maxY - atRest.frame.maxY
        XCTAssertGreaterThanOrEqual(gap, 7)
        XCTAssertLessThanOrEqual(gap, 21, "avoid adding full bottom safe area and input padding twice")
        capture("preview-daily-composer-rest-light")
        let keyboard = app.keyboards.firstMatch
        field.tap()
        dismissKeyboardIntroduction()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 8), "the first tap must open the keyboard")
        field.typeText(draft)
#else
        let field = control("daily-composer")
        field.tap()
        enter(draft, in: field)
#endif
        assertInput("daily-composer", equals: draft)
#if os(iOS)
        XCTAssertTrue(keyboard.exists)
        let shell = control("composer-shell")
        XCTAssertTrue(shell.waitForExistence(timeout: 8))
        XCTAssertEqual(shell.frame.height, 48, accuracy: 1)
        // Keyboard starts at the key rows. The system inputView also owns
        // the suggestion bar above them, even when its suggestions are blank.
        let inputView = app.otherElements.matching(identifier: "inputView").firstMatch
        XCTAssertTrue(inputView.waitForExistence(timeout: 8))
        let surface = inputView.frame
        XCTAssertTrue(surface.insetBy(dx: -1, dy: -1).contains(keyboard.frame))
        XCTAssertLessThanOrEqual(field.frame.maxY, surface.minY)
        XCTAssertEqual(surface.minY - shell.frame.maxY, 8, accuracy: 1)
#endif
        capture("preview-daily-composer-single-light")
        let body = requireDocument("the empty inline note")
#if os(macOS)
        let draftFrame = field.frame
        let bodyOrigin = body.frame.minY
#endif
        body.tap()
#if os(iOS)
        require(control("focus-composer"), "return from the inline editor")
        assertHidden("daily-composer")
#else
        require(field, "desktop capture above the active day note")
        assertInput("daily-composer", equals: draft)
        XCTAssertEqual(field.frame.minY, draftFrame.minY, accuracy: 1)
        XCTAssertEqual(body.frame.minY, bodyOrigin, accuracy: 1, "The clicked line should remain under the cursor")
#endif
        capture("preview-daily-inline-focused-light")
        enter("/", in: body)
        let first = command("Текст")
        let fourth = command("Заголовок 3")
        require(first, "paragraph in the embedded slash menu")
        require(fourth, "four whole commands next to the insertion point")
#if os(iOS)
        XCTAssertTrue(keyboard.exists)
        XCTAssertTrue(inputView.exists)
        XCTAssertTrue(inputView.frame.insetBy(dx: -1, dy: -1).contains(keyboard.frame))
        XCTAssertLessThanOrEqual(fourth.frame.maxY, inputView.frame.minY)
#endif
        capture("preview-daily-command-rows-light")
        first.tap()
        let text = "Читать"
        enter(text, in: body)
        assertDocumentValue(text, in: body)
        capture("preview-daily-inline-text-light")
#if os(macOS)
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.5)).tap()
#else
        tapControl("focus-composer")
#endif
        assertInput("daily-composer", equals: draft)
        require(field, "the same Inbox draft")
#if os(iOS)
        XCTAssertTrue(keyboard.exists)
        XCTAssertEqual(inputView.frame.minY - shell.frame.maxY, 8, accuracy: 1)
#endif
        capture("preview-daily-composer-return-light")
#if os(iOS)
        // The handoff itself must focus the field. Type through the app
        // without tapping it again or setting the selection from the test.
        app.typeText("!")
        assertInput("daily-composer", equals: draft + "!")
        capture("preview-daily-composer-continued-light")
        app.typeText(XCUIKeyboardKey.delete.rawValue)
        assertInput("daily-composer", equals: draft)
#else
        // Type into the first responder without re-clicking the field. A
        // nonempty session can otherwise mask an empty recycled NSTextView.
        enter("!", in: field)
        assertInput("daily-composer", equals: draft + "!")
        app.typeKey(.delete, modifierFlags: [])
        assertInput("daily-composer", equals: draft)
#endif
        tapControl("nav-notes")
        require(control("create-note"), "leave the current day without sending")
        tapControl("nav-daily")
        assertInput("daily-composer", equals: draft)
#if os(iOS)
        let selected = control("date-" + day)
        require(selected, "the selected day before browsing")
        let origin = selected.frame.midX
        let start = selected.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        start.press(forDuration: 0.08, thenDragTo: start.withOffset(CGVector(dx: 100, dy: 0)),
                    withVelocity: .slow, thenHoldForDuration: 0.2)
        let moved = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            selected.exists && selected.isSelected && selected.frame.midX > origin + 40 &&
                self.control("date-" + self.dayKey(-4)).exists
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [moved], timeout: 8), .completed)
#else
        tapControl("calendar-toggle")
        tapControl("next-month")
#endif
        assertInput("daily-composer", equals: draft)
        XCTAssertTrue(control("daily-open-note-" + day).exists)
        capture("preview-calendar-browsed-light")
#if os(iOS)
        tapControl("date-" + dayKey(-1))
#else
        tapControl("calendar-toggle")
        tapControl("calendar-previous-day")
#endif
        require(control("daily-open-note-" + dayKey(-1)), "explicit selection of yesterday")
        XCTAssertNotEqual(control("daily-composer").value as? String, draft)
        tapControl("calendar-today")
        assertInput("daily-composer", equals: draft)
        capture("preview-calendar-returning-light")
        assertDocumentValue(text, in: requireDocument("the same inline note after returning to today"))
        capture("preview-calendar-selected-light")
#if os(macOS)
        // The system Notes menu must remain usable while all app navigation
        // is hidden. Neither shortcut confirms a local draft.
        let expanded = draft + "\nСписок"
        field.tap()
        app.typeKey("a", modifierFlags: .command)
        enter(expanded, in: field)
        assertInput("daily-composer", equals: expanded)
        // AppKit can expose a 65 pt text view inside a clipped 44 pt
        // viewport if Fabric coalesced the first replacement after Select All.
        // Check before any further keystroke can publish the missing update.
        let viewport = app.scrollViews.containing(.textView, identifier: "daily-composer").firstMatch
        let fits = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard viewport.exists, field.exists else { return false }
            let frame = field.frame
            return frame.height >= 65 && viewport.frame.insetBy(dx: -1, dy: -1).contains(frame)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [fits], timeout: 10), .completed, "both lines after changing the day")
        require(control("expand-draft"), "the first replacement reached the draft")
        capture("preview-daily-first-replacement-light")
        for key in ["n", "k"] {
            tapControl("expand-draft")
            require(control("create-draft-note"), "local draft before a system command")
            assertHidden("desktop-toggle-sidebar")
            assertDocument(expanded)
            app.typeKey(key, modifierFlags: .command)
            if key == "k" {
                require(control("desktop-close-search"), "Find from the system menu")
                capture("preview-daily-draft-search-light")
                tapControl("desktop-close-search")
            }
            assertInput("daily-composer", equals: expanded)
            assertHidden("create-draft-note")
            XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'daily-capture-'")).count, 0)
        }
        capture("preview-daily-draft-menu-return-light")
        tapControl("nav-profile")
        chooseAppearance(dark: true)
        tapControl("nav-daily")
        assertInput("daily-composer", equals: expanded)
        let darkBody = requireDocument("the inline editor after switching themes")
        darkBody.tap()
        require(field, "the dark draft while editing the note")
        assertInput("daily-composer", equals: expanded)
        capture("preview-daily-inline-focused-dark")
        app.typeKey("n", modifierFlags: .command)
        assertInput("daily-composer", equals: expanded)
        enter("!", in: field)
        let completeText = expanded + "!"
        assertInput("daily-composer", equals: completeText)
        capture("preview-daily-composer-continued-dark")
        tapControl("send-capture")
        let sent = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'daily-capture-' AND label == %@", completeText)).firstMatch
        require(sent, "the exact multiline draft and new character as one message")
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'daily-capture-'")).count, 1)
        waitForSaved()
        capture("preview-daily-composer-sent-dark")
#endif
    }

    func testDailyPreview() {
        resetWorkspaceAfterTest = true
#if os(iOS)
        // The dark relaunch took up to 173s. The same-account reset and its
        // empty-state checks in tearDown continued through 205s on a cold host.
        executionTimeAllowance = 240
#elseif os(macOS)
        // 95s for a single pass in 51370448104. Exercise the transition
        // repeatedly with a live caret within the existing Mac test limit.
        executionTimeAllowance = 180
#endif
        let thought = "Идея для следующего шага"
        launch(dark: false, reset: true)
        let day = dayKey()
        capture("preview-daily-empty-light")

        // A task is the first block in this day's document. Keep both that
        // block and the later inbox message in view through the cold open.
        let task = "Собрать идеи для интерфейса"
        app.buttons["add-task-\(day)"].tap()
#if os(iOS)
        let taskField = app.textFields["daily-task-input"]
        require(taskField, "the native task input")
        enter(task, in: taskField)
        dismissKeyboardIntroduction()
        assertNativeDraftValue("daily-task-input", equals: task, "The task must be complete before saving")
#else
        let taskField = control("daily-task-input")
        require(taskField, "the inline task input")
        taskField.tap()
        enter(task, in: taskField)
#endif
        app.buttons["save-daily-task"].tap()

        // Match the completed task and keyboard sequence in NotesTests.
        let checkbox = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", task)).firstMatch
        require(checkbox, "the saved task")
        XCTAssertEqual(checkbox.frame.width, 44, accuracy: 1)
        XCTAssertEqual(checkbox.frame.height, 44, accuracy: 1)
        // The leading 11 pt used to be outside the swipe row's clip.
        let leadingEdge = checkbox.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 4, dy: 22))
#if os(iOS)
        leadingEdge.tap()
        let checkedValue = "checkbox, checked"
#else
        leadingEdge.click()
        let checkedValue = "checked"
#endif
        let checked = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", checkedValue), object: checkbox)
        XCTAssertEqual(XCTWaiter.wait(for: [checked], timeout: 10), .completed)
        let body = requireDocument("the inline Daily editor")
#if os(iOS)
        let dailyFeed = control("daily-scroll")
        let visibleBody = body.frame.intersection(dailyFeed.frame).intersection(app.frame)
        XCTAssertGreaterThanOrEqual(visibleBody.height, 24)
        app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: visibleBody.midX - app.frame.minX, dy: visibleBody.midY - app.frame.minY)).tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10))
        app.typeText("/")
#else
        let dailyWindow = app.windows["Doompile"]
        let wide = dailyWindow.frame.size
        XCTAssertGreaterThanOrEqual(wide.width, 900)
        addTeardownBlock {
            if dailyWindow.exists && dailyWindow.frame.size != wide {
                Self.resizeWindow(dailyWindow, to: wide.width, height: wide.height)
            }
        }
        Self.resizeWindow(dailyWindow, to: 480, height: 520)
        body.tap()
        enter("/", in: body)
#endif
        let paragraph = command("Текст")
        require(paragraph, "the paragraph command in Daily")
        let fourth = command("Заголовок 3")
        require(fourth, "four commands below the caret with a completed task")
#if os(iOS)
        let menuVisible = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let clip = dailyFeed.frame.intersection(self.app.frame)
            let visible = clip.insetBy(dx: -1, dy: -1)
            return !clip.isEmpty && clip.maxY <= keyboard.frame.minY &&
                visible.contains(paragraph.frame) && visible.contains(fourth.frame)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [menuVisible], timeout: 10), .completed)
#endif
        capture("preview-daily-task-commands-light")
        paragraph.tap()
        let bodyText = (1...8).map { "Строка \($0) заметки дня" }.joined(separator: "\n")
            + "\nСегодня довести одну хорошую идею до конца."
#if os(iOS)
        assertDocumentValue("", in: body)
        app.typeText(bodyText)
#else
        enter(bodyText, in: body)
#endif
        assertDocumentValue(bodyText, in: body)
#if os(iOS)
        XCTAssertTrue(keyboard.exists)
        // The text view includes 8 pt of bottom padding. Only that padding
        // may extend past the clip, never the final line itself.
        let lastLine = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            body.frame.maxY - 8 <= dailyFeed.frame.maxY + 1
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [lastLine], timeout: 10), .completed)
#else
        capture("preview-daily-task-text-compact-light")
        Self.resizeWindow(dailyWindow, to: wide.width, height: wide.height)
        assertDocumentValue(bodyText, in: body)
        // The text view is still focused. Cross the sidebar and day-plan
        // boundaries in both directions, including the last painted width
        // of a resize that stopped responding in 51380120437.
        for width in [CGFloat(676), wide.width, 480, wide.width] {
            Self.resizeWindow(dailyWindow, to: width)
            assertDocumentValue(bodyText, in: body)
        }
#endif
        capture("preview-daily-task-wrapped-caret-light")
#if os(macOS)
        tapControl("daily-composer")
#else
        tapControl("focus-composer")
#endif
        let composer = control("daily-composer")
        require(composer, "the quick capture input")
        composer.tap()
#if os(iOS)
        let single = composer.frame.height
        XCTAssertLessThanOrEqual(single, 46)
        let wrapped = String(repeating: "День ", count: 17) + "Планы"
        enter(wrapped, in: composer)
        assertNativeDraftValue("daily-composer", equals: wrapped, "Text must wrap at the field width")
        XCTAssertFalse(control("expand-draft").exists)
        XCTAssertGreaterThanOrEqual(composer.frame.height, single + 20)
        let leftEdge = composer.frame.minX
        app.typeText("!")
        assertNativeDraftValue("daily-composer", equals: wrapped + "!", "The 91st character must survive")
        require(control("expand-draft"), "the expansion action above the send button")
        XCTAssertEqual(leftEdge, composer.frame.minX, accuracy: 1)
        capture("preview-daily-wrapped-light")
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: wrapped.count + 1))
        assertNativeDraftValue("daily-composer", equals: "", "Manual deletion must clear the field")
        XCTAssertEqual(composer.frame.height, single, accuracy: 1)
        XCTAssertFalse(control("expand-draft").exists)
        capture("preview-daily-cleared-light")
#else
        let viewport = app.scrollViews.containing(.textView, identifier: "daily-composer").firstMatch
        XCTAssertTrue(viewport.waitForExistence(timeout: 10))
        let single = viewport.frame.height
        XCTAssertLessThanOrEqual(single, 46)
        let multiline = (1...8).map { "Строка \($0) длинной быстрой заметки" }.joined(separator: "\n")
        enter(multiline, in: composer)
        let grown = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            (composer.value as? String) == multiline && abs(viewport.frame.height - 180) <= 2
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [grown], timeout: 10), .completed,
                       "Expected all eight lines and a 180 pt viewport, got \(viewport.frame.height) pt")
        require(control("expand-draft"), "the expansion action on a multiline draft")
        capture("preview-daily-wrapped-light")
        app.typeKey("a", modifierFlags: .command)
        app.typeKey(XCUIKeyboardKey.delete.rawValue, modifierFlags: [])
        let shrunk = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            (composer.value as? String) == "" && abs(viewport.frame.height - single) <= 1
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [shrunk], timeout: 10), .completed)
        XCTAssertFalse(control("expand-draft").exists)
        capture("preview-daily-cleared-light")
#endif
        enter(thought, in: composer)
#if os(iOS)
        assertNativeDraftValue("daily-composer", equals: thought,
                               "Quick capture must preserve its exact Unicode input")
#else
        let typed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            (composer.value as? String) == thought
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [typed], timeout: 5), .completed,
                       "Quick capture must preserve its exact Unicode input")
#endif
        require(app.buttons["send-capture"], "the Send button")
        capture("preview-daily-draft-light")
        app.buttons["send-capture"].tap()
        let cleared = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            // AX can replace this element while applying the cleared value.
            let current = self.control("daily-composer")
            return current.exists && ((current.value as? String) == "" || current.value == nil)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [cleared], timeout: 12), .completed,
                       "Sending must clear the quick capture input")

        let captureRow = app.buttons.matching(NSPredicate(format: "label == %@", thought)).firstMatch
        let dailyHeader = app.buttons["daily-open-note-\(day)"]
#if os(macOS)
        let feed = app.scrollViews.containing(.button, identifier: "daily-open-note-\(day)").firstMatch
#else
        let feed = control("daily-scroll")
#endif
        reveal(captureRow, in: feed)
        capture("preview-daily-light")
        reveal(dailyHeader, in: feed)
        dailyHeader.tap()
        let document = requireDocument("the complete Daily note")
        assertDocumentValue([task, bodyText, thought].joined(separator: "\n"), in: document, taskLabel: task)
#if os(macOS)
        require(control("note-attach"), "the document's attachment command")
#else
        require(command("Добавить блок"), "the full note toolbar")
#endif
        waitForSaved()
        capture("preview-daily-document-light")

        app.terminate()
#if os(macOS)
        // A folded text view's AX centre is below its three visible lines.
        // Check the visible toggle first, then the actual hit target and value.
        launch(dark: true, awaitDailyEditor: false)
        let fold = "daily-body-toggle-" + day
        require(control(fold), "the folded daily note after the dark relaunch", timeout: 45)
        let foldedEditor = self.document()
        XCTAssertTrue(foldedEditor.waitForExistence(timeout: 10))
        let visibleLines = control(fold).frame.minY - foldedEditor.frame.minY
        XCTAssertGreaterThan(visibleLines, 60, "Show the opening lines of the saved text")
        capture("preview-daily-folded-dark")
        tapControl(fold)
        let restoredBody = requireDocument("the reopened daily editor")
        assertDocumentValue(bodyText, in: restoredBody)
        XCTAssertLessThan(visibleLines, restoredBody.frame.height, "Expanding must reveal more of the restored note")
        capture("preview-daily-unfolded-dark")
        tapControl(fold)
#else
        launch(dark: true)
#endif
        reveal(captureRow, in: feed)
        XCTAssertEqual(captureRow.label, thought, "The exact quick capture must survive app restart")
        capture("preview-daily-dark")
#if os(macOS)
        let boundary = app.buttons["previous-day"]
        XCTAssertTrue(boundary.waitForExistence(timeout: 10))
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
        require(boundary, "the visible previous-day pull target")
        let visibleTarget = boundary.frame.intersection(feed.frame).intersection(windowFrame)
        XCTAssertGreaterThanOrEqual(visibleTarget.width, 44)
        XCTAssertGreaterThanOrEqual(visibleTarget.height, 44,
                                    "The day-pull target must be visible above the composer before dragging")
        let pull = window.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(
            dx: visibleTarget.midX - windowFrame.minX, dy: visibleTarget.midY - windowFrame.minY))
        let calendar = Calendar(identifier: .gregorian)
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = calendar
        formatter.dateFormat = "yyyy-MM-dd"
        let previousDate = calendar.date(byAdding: .day, value: -1, to: formatter.date(from: day)!)!
        let previousDay = formatter.string(from: previousDate)
        XCTAssertFalse(control("daily-open-note-\(previousDay)").exists)
        let geometry = XCTAttachment(string: "window=\(windowFrame); feed=\(feed.frame); boundary=\(boundary.frame); visible=\(visibleTarget)")
        geometry.name = "preview-daily-pull-geometry"
        geometry.lifetime = .keepAlways
        add(geometry)
        capture("preview-daily-boundary-ready-dark")
        pull.press(forDuration: 0.1, thenDragTo: pull.withOffset(CGVector(dx: 0, dy: -145)), withVelocity: .slow, thenHoldForDuration: 0.7)
        XCTAssertTrue(control("daily-open-note-\(previousDay)").waitForExistence(timeout: 15),
                      "The committed pull must append yesterday's actual daily note")
        capture("preview-daily-boundary-ended-dark")
        require(control("nav-profile"), "the desktop settings destination")
        control("nav-profile").tap()
        let appearance = control("settings-appearance")
        require(appearance, "appearance preferences")
        let storage = control("profile-save-status")
        XCTAssertTrue(storage.waitForExistence(timeout: 8))
        let status = storage.label + (storage.value as? String ?? "")
        XCTAssertTrue(status.contains("Сохранено на устройстве"))
        XCTAssertTrue(status.contains("Облако не подключено"))
        capture("preview-profile-before-hot-light")
        chooseAppearance(dark: false)
        waitForLightAppearance(appearance)
        waitForLightNavigationInk()
        capture("preview-profile-after-hot-light")
        XCTAssertFalse(control("agentic-search-open").exists, "Safari search settings are available only in the iOS app")
#endif
    }

#if os(iOS)
    /// Keep the real touch and keyboard path of testMinimalNotebookAndEditorPersist.
    /// The second cold open, after restoring a formatted version, matters here.
    func testHistoryPreview() {
        // Run 49106328755 reached the last keystroke at 197 s. With the last
        // comparison, keyboard measurements and a ~22 s reset, allow a minute
        // for variation across the four launches within the same 12 min step.
        executionTimeAllowance = 300
        let title = "С чистого листа"
        let body = "Одна мысль. Одна заметка. И немного важного."
        let original = title + "\n" + body
        let changed = title + " — правка\n" + body
        let padding = CGVector(dx: 0.95, dy: 0.95)
        func openNotes(dark: Bool, reset: Bool = false) {
            launch(dark: dark, reset: reset, awaitDailyEditor: false)
            control("nav-notes").tap()
            require(app.buttons["create-note"], "the note list")
        }
        func replace(_ value: String, sample: String) {
            let field = requireDocument("the reopened editor")
            field.coordinate(withNormalizedOffset: padding).tap()
            capture("preview-history-caret-\(sample)")
            app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: original.count + 4))
            assertDocument("")
            app.typeText(value)
            // After autoscroll, the whole WKWebView text area's hit point can
            // be outside the visible page. No tap is needed to read its value.
            assertDocumentValue(value, in: field)
        }
        resetWorkspaceAfterTest = true
        openNotes(dark: false, reset: true)
        app.buttons["create-note"].tap()
        let field = requireDocument("the new note")
        field.tap()
        dismissKeyboardIntroduction()
        app.typeText(original)
        assertDocument(original)
        field.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 100, dy: 100)).doubleTap()
        let bold = command("Жирный")
        require(bold, "bold for the selected word")
        capture("preview-history-selection-light")
        bold.tap()
        field.coordinate(withNormalizedOffset: padding).tap()
        assertDocument(original)
        waitForSaved()
        capture("preview-history-formatted-light")
        for dark in [false, true] {
            let theme = dark ? "dark" : "light"
            app.terminate()
            openNotes(dark: dark)
            let note = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
            require(note, "the formatted note")
            note.tap()
            assertDocument(original)
            capture("preview-history-open-\(theme)")
            replace(changed, sample: theme)
            app.buttons["note-more"].tap()
            require(app.buttons["note-history"], "version history")
            // Replacing text leaves WebKit focused. Both actions below
            // Move must be usable immediately, without scrolling the menu.
            require(app.buttons["delete-note"], "the bottom action after keyboard dismissal")
            XCTAssertFalse(app.keyboards.firstMatch.exists)
            capture("preview-history-menu-\(theme)")
            app.buttons["note-history"].tap()
            let previous = app.buttons.matching(NSPredicate(
                format: "identifier BEGINSWITH %@ AND label ENDSWITH %@", "history-version-", ". " + title)).firstMatch
            require(previous, "the old title in version history")
            previous.tap()
            let version = command("Текст версии")
            let restored = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                version.exists && self.normalized(version.value as? String ?? "") == self.normalized(original)
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [restored], timeout: 15), .completed)
            app.buttons["history-diff"].tap()
            for label in ["Добавлено: " + title, "Убрано: " + title + " — правка"] {
                let line = app.descendants(matching: .any).matching(NSPredicate(
                    format: "label == %@ OR value == %@", label, label)).firstMatch
                XCTAssertTrue(line.waitForExistence(timeout: 10))
            }
            capture("preview-history-diff-\(theme)")
            app.buttons["history-restore"].tap()
            assertDocument(original)
            waitForSaved()
            capture("preview-history-restored-\(theme)")
        }
        app.buttons["note-more"].tap()
        require(app.buttons["delete-note"], "delete the restored note")
        app.buttons["delete-note"].tap()
        require(control("confirm-delete-note"), "delete the named note only after confirmation")
        capture("preview-history-confirm-dark")
        tapControl("confirm-delete-note")
        restoreFromTrash(title, sample: "preview-history-trash-dark")
        tapControl("nav-notes")
        let restoredNote = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        require(restoredNote, "the restored original in the library")
        restoredNote.tap()
        assertDocument(original)
        replace(title + " — очень длинная первая строка заметки, которая занимает несколько строк и прокручивается вместе со всем документом\n" + body + "\nПродолжаем писать с открытой клавиатурой.", sample: "restored-dark")
        let toolbar = command("Добавить блок")
        require(toolbar, "the editor toolbar after scrolling")
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        XCTAssertLessThanOrEqual(toolbar.frame.maxY, keyboard.frame.minY)
        let bounds = XCTAttachment(string:
            "document=\(document().frame) toolbar=\(toolbar.frame) keyboard=\(keyboard.frame) app=\(app.frame)")
        bounds.name = "preview-history-long-bounds"
        bounds.lifetime = .keepAlways
        add(bounds)
        capture("preview-history-long-dark")
    }
#endif

#if os(iOS)
    /// Exercise the inline WebView and the same two blocks in the full Daily note.
    func testBlockGesturesPreview() {
        executionTimeAllowance = 180
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true)
        let first = "Сначала"
        let second = "Потом"
        let original = first + "\n" + second
        let reversed = second + "\n" + first
        let field = document()
        field.tap()
        dismissKeyboardIntroduction()
        capture("preview-inline-handle-empty-light")
        app.typeText(first)
        assertDocumentValue(first, in: field)
        let one = command("Блок: " + first)
        let two = command("Блок: " + second)
        require(one, "the handle at the first line of the daily editor")
        capture("preview-inline-handle-typed-light")
        let text = app.webViews.staticTexts[first].firstMatch
        if text.exists && !text.frame.isEmpty {
            XCTAssertEqual(one.frame.midY, text.frame.midY, accuracy: 1)
        }
        app.typeText("\n" + second)
        assertDocumentValue(original, in: field)
        require(two, "two distinct block handles")
        capture("preview-inline-two-blocks-light")
        tapControl("daily-open-note-" + dayKey())
        let full = requireDocument("the full day for reordering")
        assertDocumentValue(original, in: full)
        require(command("Добавить блок"), "the full editor toolbar")
        require(one, "the first block in the full document")
        require(two, "the next block in that document")
        XCTAssertLessThan(one.frame.midY, two.frame.midY)
        capture("preview-daily-before-drag-light")
        let center = CGVector(dx: 0.5, dy: 0.5)
        let source = one.coordinate(withNormalizedOffset: center)
        let after = two.coordinate(withNormalizedOffset: center).withOffset(CGVector(dx: 2, dy: 13))
        source.press(forDuration: 0.10, thenDragTo: after, withVelocity: .slow, thenHoldForDuration: 0.45)
        assertDocumentValue(reversed, in: full)
        XCTAssertLessThan(two.frame.midY, one.frame.midY)
        capture("preview-daily-after-drag-light")
        let origin = one.frame.midX
        for direction in [CGFloat(1), CGFloat(-1)] {
            let from = one.coordinate(withNormalizedOffset: center)
            let to = from.withOffset(CGVector(dx: direction * 35, dy: 1))
            from.press(forDuration: 0.10, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.4)
            let expected = origin + (direction > 0 ? 18 : 0)
            let committed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                one.exists && abs(one.frame.midX - expected) <= 2
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [committed], timeout: 8), .completed)
            XCTAssertFalse(command("Команды блока").exists)
            assertDocumentValue(reversed, in: full)
            capture(direction > 0 ? "preview-block-indent-light" : "preview-block-outdent-light")
        }
        waitForSaved()
        // The left side of a block grip overlaps the navigation edge. A
        // stationary tap there must still open the ordinary block menu.
        one.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.5)).tap()
        require(command("Заголовок 2"), "the block menu after a tap within the edge strip")
        capture("preview-block-edge-menu-light")
        tapControl("back-to-notes")
        assertDocument(reversed)
        capture("preview-inline-reordered-light")
    }

    /// Only vertical scrolling or opening a confirmation may dismiss the
    /// composer keyboard. A linked note must survive cancelling the sheet.
    func testInboxSwipesPreview() {
        executionTimeAllowance = 180
        resetWorkspaceAfterTest = true
        launch(dark: true, reset: true, awaitDailyEditor: false)
        let message = "Маршрут"
        let composer = control("daily-composer")
        let keyboard = app.keyboards.firstMatch
        let yesterday = dayKey(-1)
        let previous = control("daily-open-note-" + yesterday)
        func checkDismissed() {
            let hidden = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !keyboard.exists }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [hidden], timeout: 8), .completed)
        }
        tapControl("daily-composer")
        enter(message, in: composer)
        assertInput("daily-composer", equals: message)
        tapControl("send-capture")
        let row = app.buttons.matching(NSPredicate(format: "label == %@", message)).firstMatch
        require(row, "the only message in Daily")
        let identifier = row.identifier
        XCTAssertTrue(identifier.hasPrefix("daily-capture-"))
        XCTAssertTrue(keyboard.exists)
        let vertical = row.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.5))
        vertical.press(forDuration: 0.06, thenDragTo: vertical.withOffset(CGVector(dx: 4, dy: -116)),
                       withVelocity: .slow, thenHoldForDuration: 0.25)
        checkDismissed()
        XCTAssertFalse(previous.exists)
        require(row, "vertical scrolling kept the original message")
        capture("preview-inbox-vertical-dark")
        row.press(forDuration: 0.72)
        tapControl("promote-capture")
        requireDocument("the note owned by this inbox link")
        waitForSaved()
        tapControl("back-to-notes")
        tapControl("daily-composer")
        XCTAssertTrue(keyboard.waitForExistence(timeout: 8))
        let link = control(identifier)
        require(link, "the same capture after becoming a note link")
        let top = composer.frame.minY
        let y = link.frame.midY
        let start = link.coordinate(withNormalizedOffset: CGVector(dx: 0.76, dy: 0.5))
        start.press(forDuration: 0.09, thenDragTo: start.withOffset(CGVector(dx: -68, dy: 13)),
                    withVelocity: .slow, thenHoldForDuration: 0.14)
        let remove = control("swipe-left")
        require(remove, "the uncovered delete action")
        XCTAssertTrue(keyboard.exists)
        XCTAssertEqual(composer.frame.minY, top, accuracy: 1)
        XCTAssertEqual(link.frame.midY, y, accuracy: 1)
        capture("preview-inbox-link-revealed-dark")
        remove.tap()
        require(control("confirm-remove-capture"), "separate confirmation before moving the note to Trash")
        checkDismissed()
        capture("preview-inbox-link-confirm-dark")
        tapControl("cancel-remove-capture")
        require(link, "the original link after cancelling")
        XCTAssertFalse(control("undo-delete").exists)
        XCTAssertFalse(previous.exists)
        // Leave the row towards the top edge of the feed. Even with the
        // keyboard down, this must not arm a pull to the previous day.
        let settledY = link.frame.midY
        let across = link.coordinate(withNormalizedOffset: CGVector(dx: 0.82, dy: 0.5))
        across.press(forDuration: 0.08, thenDragTo: across.withOffset(CGVector(dx: -192, dy: -75)),
                     withVelocity: .slow, thenHoldForDuration: 0.22)
        require(remove, "a long horizontal pull leaves only the delete button")
        XCTAssertFalse(control("confirm-remove-capture").exists)
        XCTAssertFalse(previous.exists)
        XCTAssertEqual(link.frame.midY, settledY, accuracy: 1)
        capture("preview-inbox-link-drift-dark")
        let reverse = link.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.5))
        reverse.press(forDuration: 0.08, thenDragTo: reverse.withOffset(CGVector(dx: 125, dy: 32)),
                      withVelocity: .slow, thenHoldForDuration: 0.2)
        assertHidden("swipe-left")
        assertHidden("swipe-right")
        require(link, "closing the action neither opens the note nor pins it")
        XCTAssertFalse(previous.exists)
        XCTAssertEqual(link.frame.midY, settledY, accuracy: 1)
        capture("preview-inbox-link-closed-dark")
        let boundary = app.buttons["previous-day"]
        require(boundary, "the bottom of today")
        let pull = boundary.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        pull.press(forDuration: 0.1, thenDragTo: pull.withOffset(CGVector(dx: 0, dy: -145)),
                   withVelocity: .slow, thenHoldForDuration: 0.7)
        require(previous, "pulling again with no keyboard opens yesterday")
        XCTAssertTrue(control("date-" + yesterday).isSelected)
        capture("preview-inbox-previous-day-dark")
    }

    // Reproduce the cold Daily mount after a live theme change and the
    // exact slash sequence used by the bundled app's checklist test.
    func testChecklistAfterRelaunchPreview() {
        executionTimeAllowance = 180
        resetWorkspaceAfterTest = true
        launch(dark: true, reset: true)
        control("nav-search").press(forDuration: 0.9)
        chooseAppearance(dark: false)
        capture("preview-before-checklist-relaunch-light")
        app.terminate()
        launch(dark: false, reset: true)
        capture("preview-daily-before-checklist-light")
        tapControl("nav-notes")
        tapControl("create-note")
        let field = requireDocument("the document for a plain checklist")
        field.tap()
        let title = "Документ из блоков"
        enter(title, in: field)
        assertDocumentValue(title, in: field)
        app.typeText("\n/h2")
        let heading = command("Заголовок 2")
        require(heading, "the second-level heading")
        heading.tap()
        enter("Планы", in: field)
        assertDocumentValue(title + "\nПланы", in: field)
        app.typeText("\n/todo")
        let checklist = command("Чек-лист")
        require(checklist, "the checklist command for /todo")
        checklist.tap()
        let task = "Собрать идеи"
        enter(task, in: field)
        let content = title + "\nПланы\n" + task
        assertDocumentValue(content, in: field, taskLabel: task)
        capture("preview-checklist-input-light")
        app.typeText("\n\n")
        enter("Строка с отступом", in: field)
        assertDocumentValue(content + "\nСтрока с отступом", in: field, taskLabel: task)
        require(command("Блок: Строка с отступом"), "the paragraph after the list")
        capture("preview-checklist-exit-light")
    }

    /// Cover the full WebView and its software keyboard on a fresh workspace.
    /// No DOM calls, injected input or system keyboard preferences.
    func testKeyboardCommandsPreview() {
        executionTimeAllowance = 180
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("nav-notes")
        tapControl("create-note")
        let field = requireDocument("the empty note for the keyboard sequence")
        field.tap()
        enter("ABC", in: field)
        let keyboard = app.keyboards.firstMatch
        let hide = command("Скрыть клавиатуру")
        let toolbar = command("Добавить блок")
        require(hide, "hiding the software keyboard")
        hide.tap()
        let hidden = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !keyboard.exists }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [hidden], timeout: 8), .completed)
        capture("preview-keyboard-down-light")
        // A tap in the middle of the AX TextView can place the caret before
        // "A". Tap to the right of the actual first line and verify input.
        let line = command("Блок: ABC")
        require(line, "the heading after dismissing the keyboard")
        line.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .withOffset(CGVector(dx: app.frame.width * 0.5, dy: 0)).tap()
        dismissKeyboardIntroduction()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 8))
        app.typeText("D")
        assertDocumentValue("ABCD", in: field)
        capture("preview-keyboard-caret-light")
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 4))
        assertDocument("")
        require(toolbar, "the toolbar below the empty editor")
        capture("preview-keyboard-empty-light")
        let y = toolbar.frame.midY
        for (index, direction) in [CGFloat(-1), CGFloat(1)].enumerated() {
            let box = app.webViews.firstMatch.frame.intersection(app.frame)
            let bottom = toolbar.frame.minY - 15
            let delta = min(CGFloat(145), (bottom - box.minY) * 0.6)
            XCTAssertGreaterThan(delta, 60)
            let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(
                dx: box.midX, dy: direction < 0 ? bottom : bottom - delta))
            start.press(forDuration: 0.06,
                        thenDragTo: start.withOffset(CGVector(dx: 0, dy: direction * delta)),
                        withVelocity: .fast, thenHoldForDuration: 0.15)
            XCTAssertTrue(keyboard.exists)
            XCTAssertLessThanOrEqual(toolbar.frame.maxY, keyboard.frame.minY + 1)
            XCTAssertEqual(toolbar.frame.midY, y, accuracy: 2)
            capture("preview-keyboard-drag-\(index)-light")
        }
        let calendar = command("Вставить встречу")
        require(calendar, "direct meeting shortcut without scrolling")
        let anchor = hide.frame
        let origin = calendar.frame
        for (index, dx) in [CGFloat(-84), CGFloat(84)].enumerated() {
            let target = calendar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            target.press(forDuration: 0.08, thenDragTo: target.withOffset(CGVector(dx: dx, dy: 1)),
                         withVelocity: .slow, thenHoldForDuration: 0.2)
            let moved = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                index == 0 ? calendar.frame.midX < origin.midX - 2 : abs(calendar.frame.midX - origin.midX) < 2
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [moved], timeout: 8), .completed)
            XCTAssertEqual(hide.frame.midX, anchor.midX, accuracy: 1)
            XCTAssertEqual(hide.frame.midY, anchor.midY, accuracy: 1)
            XCTAssertTrue(keyboard.exists)
            XCTAssertFalse(command("Заметки встречи").exists)
            assertDocument("")
            capture("preview-keyboard-commands-\(index)-light")
        }
        for (index, dx) in [CGFloat(21), CGFloat(76)].enumerated() {
            field.typeText("/вст")
            let meeting = command("Встреча")
            require(meeting, "filtered meeting command")
            XCTAssertGreaterThan(meeting.frame.width, dx)
            XCTAssertLessThanOrEqual(meeting.frame.maxY, toolbar.frame.minY + 1)
            capture("preview-command-\(index)-light")
            meeting.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: dx, dy: meeting.frame.height / 2)).tap()
            let notes = command("Заметки встречи")
            XCTAssertTrue(notes.waitForExistence(timeout: 8))
            XCTAssertTrue(keyboard.exists)
            capture("preview-command-inserted-\(index)-light")
            if index == 0 {
                let undo = command("Отменить")
                require(undo, "undo for the inserted meeting")
                undo.tap()
                let undone = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !notes.exists }, object: nil)
                XCTAssertEqual(XCTWaiter.wait(for: [undone], timeout: 8), .completed)
                // Depending on input grouping the same undo can restore
                // the slash query. Clear precisely its maximum length.
                field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 4))
            } else {
                field.typeText("Вопросы")
                let entered = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                    (notes.value as? String)?.contains("Вопросы") == true ||
                    (field.value as? String)?.contains("Вопросы") == true
                }, object: nil)
                XCTAssertEqual(XCTWaiter.wait(for: [entered], timeout: 8), .completed)
                capture("preview-command-body-light")
                // This clean Simulator has no pre-grant in the keyboard case.
                // Deny only the Doompile microphone prompt, after an explicit tap.
                let record = command("Записать встречу")
                require(record, "the microphone in the meeting card")
                record.tap()
                let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
                let prompt = springboard.alerts.firstMatch
                let microphone = NSPredicate(format: "label CONTAINS[c] 'microphone' OR label CONTAINS[c] 'микрофон'")
                guard prompt.waitForExistence(timeout: 10),
                      prompt.label.localizedCaseInsensitiveContains("microphone") ||
                      prompt.label.localizedCaseInsensitiveContains("микрофон") || prompt.staticTexts.matching(microphone).firstMatch.exists,
                      prompt.debugDescription.localizedCaseInsensitiveContains("doompile") else {
                    XCTFail("Expected the system microphone prompt for Doompile")
                    return
                }
                let deny = prompt.buttons.matching(NSPredicate(format:
                    "label IN %@", ["Don’t Allow", "Don't Allow", "Не разрешать"])).firstMatch
                XCTAssertTrue(deny.isHittable)
                deny.tap()
                let notice = control("recording-start-error")
                XCTAssertTrue(notice.waitForExistence(timeout: 10))
                XCTAssertTrue(notice.label.localizedCaseInsensitiveContains("микрофон"))
                XCTAssertFalse(control("retry-recording").exists)
                XCTAssertFalse(control("meeting-recording-bar").exists)
                XCTAssertTrue((notes.value as? String)?.contains("Вопросы") == true ||
                              (field.value as? String)?.contains("Вопросы") == true)
                capture("preview-meeting-start-denied-light")
                app.buttons["Закрыть уведомление о записи"].tap()
                let closed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !notice.exists }, object: nil)
                XCTAssertEqual(XCTWaiter.wait(for: [closed], timeout: 5), .completed)
                XCTAssertTrue(record.isEnabled)
                capture("preview-meeting-denied-dismissed-light")
            }
        }
    }
#endif

    func testEditorPreview() {
#if os(iOS)
        // Cold Simulator took 64s to reach the list and 119s to open
        // the restored meeting after the theme change. Keep the existing
        // 180s case cap for its AX checks and the isolated account cleanup.
        executionTimeAllowance = 180
#endif
        enableInterruptedMeetingFixture()
        let title = "Следующий шаг"
        let text = title + "\nОдна заметка. Одна хорошая идея."
        launch(dark: false, reset: true, awaitDailyEditor: false)
        resetWorkspaceAfterTest = true
        control("nav-notes").tap()
        require(app.buttons["create-note"], "Create note")
        capture("preview-notes-empty-light")
        app.buttons["create-note"].tap()
        let field = requireDocument("the new note editor")
        field.tap()
        enter(text, in: field)
        assertDocument(text)
#if os(macOS)
        require(control("note-attach"), "the document's attachment command")
#else
        require(command("Добавить блок"), "the sticky editor toolbar")
#endif
        waitForSaved()
        capture("preview-editor-light")

        app.terminate()
        launch(dark: true, awaitDailyEditor: false)
        control("nav-notes").tap()
        let note = app.buttons.matching(NSPredicate(format: "label == %@", title)).firstMatch
        require(note, "the saved note in Notes")
        capture("preview-notes-dark")
        note.tap()
        assertDocument(text)
#if os(macOS)
        require(control("note-attach"), "the document's attachment command")
#else
        require(command("Добавить блок"), "the restored editor toolbar")
#endif
        capture("preview-editor-dark")
        captureSavedInterruptedMeeting()
    }

    /// Delete through an adjacent heading in the actual daily WebView.
    func testMessageBoundaryPreview() {
#if os(iOS)
        // 50953986500 verified the returned message but needed 136 s
        // through a cold relaunch with the isolated account cleared.
        executionTimeAllowance = 180
#endif
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true, awaitDailyEditor: false)
        let message = "Письмо"
        let added = "План"
        tapControl("daily-composer")
        enter(message, in: control("daily-composer"))
        assertInput("daily-composer", equals: message)
        tapControl("send-capture")
        let row = app.buttons.matching(NSPredicate(format: "label == %@", message)).firstMatch
        require(row, "one plain message")
        let original = row.identifier
        XCTAssertTrue(original.hasPrefix("daily-capture-"))
        tapControl("daily-open-note-" + dayKey())
        let field = requireDocument("the full day with the message")
        assertDocumentValue(message, in: field)
        let handle = command("Блок: " + message)
        require(handle, "the message in the document")
        let end = handle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .withOffset(CGVector(dx: 155, dy: 0))
#if os(macOS)
        end.click()
        app.typeKey(.return, modifierFlags: [])
        enter("/h2", in: field)
#else
        end.tap()
        dismissKeyboardIntroduction()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 8))
        app.typeText("\n/h2")
#endif
        let heading = command("Заголовок 2")
        require(heading, "the filtered heading command")
        heading.tap()
        enter(added, in: field)
        assertDocumentValue(message + "\n" + added, in: field)
        require(command("Блок: " + added), "a separate heading below the message")
        capture("preview-boundary-heading-light")
#if os(macOS)
        for _ in 0..<(added.count + 4) { app.typeKey(.delete, modifierFlags: []) }
#else
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: added.count + 4))
#endif
        assertDocumentValue(message, in: field)
        capture("preview-boundary-erased-light")
        enter(added, in: field)
        assertDocumentValue(message + "\n" + added, in: field)
        require(command("Блок: " + added), "a separate line after pressing Backspace")
        waitForSaved()
        capture("preview-boundary-paragraph-light")
#if os(macOS)
        tapControl("nav-daily")
#else
        tapControl("back-to-notes")
#endif
        require(row, "the original message after editing the day")
        XCTAssertEqual(row.identifier, original)
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'daily-capture-'")).count, 1)
        capture("preview-boundary-inbox-light")
    }

    private func assertInput(_ identifier: String, equals text: String) {
        let exact = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let input = self.control(identifier)
            return input.exists && (input.value as? String) == text
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [exact], timeout: 12), .completed,
                       "Expected exact text in \(identifier): \(text)")
    }

    private func assertHidden(_ identifier: String) {
        let hidden = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let element = self.control(identifier)
            return !element.exists || !element.isHittable
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [hidden], timeout: 8), .completed,
                       "\(identifier) must stop accepting interaction")
    }

    private func chooseAppearance(dark: Bool, review: Bool = false) {
        tapControl("settings-appearance")
        let choice = dark ? "dark-theme" : "light-theme"
        require(control(choice), "theme choices")
        if review { capture("preview-appearance-light") }
        control(choice).tap()
        if review { capture("preview-appearance-dark") }
        tapControl("settings-back")
        let changed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let row = self.control("settings-appearance")
            return row.exists && row.label.contains(dark ? "Тёмная" : "Светлая")
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [changed], timeout: 8), .completed,
                       "Settings must show the selected theme")
    }

#if os(macOS)
    private func navigationContrast(_ screenshot: XCUIScreenshot) -> [Int]? {
        guard let source = CGImageSourceCreateWithData(screenshot.pngRepresentation as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
              image.width >= 3, image.height >= 8 else { return nil }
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

    private func waitForLightAppearance(_ appearance: XCUIElement) {
        var previousSample: [UInt8]?
        let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard appearance.exists, appearance.label.contains("Светлая"),
                  let sample = self.lightBackgroundSample(self.app.screenshot()) else {
                previousSample = nil
                return false
            }
            if let previousSample, previousSample == sample { return true }
            previousSample = sample
            return false
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 15), .completed,
                       "The light theme must be selected and the background stable before capture")
    }

    private func waitForLightNavigationInk() {
        let navigationIcon = control("desktop-toggle-sidebar")
        var contrast: [Int]?
        let ink = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard navigationIcon.exists, !navigationIcon.frame.isEmpty else { return false }
            contrast = self.navigationContrast(navigationIcon.screenshot())
            return contrast?.contains { $0 >= 96 } == true
        }, object: nil)
        let result = XCTWaiter.wait(for: [ink], timeout: 15)
        let diagnostics = XCTAttachment(string:
            "Navigation frame: \(navigationIcon.frame)\nContrast by thirds: \(String(describing: contrast))")
        diagnostics.name = "preview-hot-light-navigation-ink"
        diagnostics.lifetime = .keepAlways
        add(diagnostics)
        if navigationIcon.exists {
            let crop = XCTAttachment(screenshot: navigationIcon.screenshot())
            crop.name = "preview-hot-light-navigation-ink-crop"
            crop.lifetime = .keepAlways
            add(crop)
        }
        XCTAssertEqual(result, .completed,
                       "The existing navigation icon must repaint with contrasting ink after dark-to-light; frame=\(navigationIcon.frame), contrast=\(String(describing: contrast))")
    }

    // The Mac field editor and WKWebView can consume keys before a React
    // handler sees them. Drive the application through AppKit the whole way.
    func testDesktopKeysPreview() {
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true)
        require(control("desktop-new-tab"), "the desktop document tab bar")
        func writeNote(_ title: String) -> String {
            app.typeKey("t", modifierFlags: .command)
            require(control("start-create"), "an empty tab opened with Command-T")
            assertHidden("note-more")
            tapControl("start-create")
            require(control("note-more"), "the new document")
            assertDocument("")
            enter(title, in: document())
            assertDocument(title)
            let tab = desktopTab(titled: title)
            require(tab, "the new document tab")
            waitForSaved()
            return String(tab.identifier.dropFirst("desktop-tab-".count))
        }
        var a = "Спринт 2"
        let b = "Спринт 13"
        let first = writeNote(a)
        app.typeKey(.leftArrow, modifierFlags: [])
        let second = writeNote(b)
        XCTAssertNotEqual(first, second)
        app.typeKey(.tab, modifierFlags: [.control, .shift])
        assertDocument(a)
        // Resume at the exact caret in the first note without clicking.
        enter("1", in: document())
        a = "Спринт 12"
        assertDocument(a)
        app.typeKey(.tab, modifierFlags: .control)
        assertDocument(b)
        app.typeKey("\\", modifierFlags: .command)
        assertHidden("create-note")
        app.typeKey("\\", modifierFlags: .command)
        require(control("create-note"), "Command-backslash restores the tree")

        app.typeKey("k", modifierFlags: .command)
        require(control("desktop-close-search"), "search from a document")
        let search = control("desktop-search-input")
        enter("Спринт", in: search)
        assertInput("desktop-search-input", equals: "Спринт")
        let firstRow = control("result-\(first)"), secondRow = control("result-\(second)")
        require(firstRow, "first document in search")
        require(secondRow, "second document in search")
        XCTAssertNotEqual(firstRow.frame.midY, secondRow.frame.midY)
        let lowerIsSecond = firstRow.frame.midY < secondRow.frame.midY
        app.typeKey(.downArrow, modifierFlags: [])
        capture("preview-desktop-key-selection-light")
        app.typeKey(.return, modifierFlags: [])
        assertHidden("desktop-close-search")
        assertDocument(lowerIsSecond ? b : a)
        app.typeKey("w", modifierFlags: .command)
        let closed = lowerIsSecond ? second : first
        assertHidden("desktop-tab-\(closed)")
        require(control("note-\(closed)"), "closing a tab keeps the saved note")
        assertDocument(lowerIsSecond ? a : b)
        app.typeKey("2", modifierFlags: .command)
        require(control("new-task"), "Command-2 opens Tasks")
        app.typeKey("3", modifierFlags: .command)
        require(control("library-new-note"), "Command-3 opens the Library")
        app.typeKey(",", modifierFlags: .command)
        require(control("settings-appearance"), "Command-comma opens Settings")
        app.typeKey("1", modifierFlags: .command)
        require(control("daily-composer"), "Command-1 returns to the inbox")
        require(control("desktop-tab-\(lowerIsSecond ? first : second)"), "the other tab remains open")
        capture("preview-desktop-key-return-light")
    }

    private func desktopTab(titled title: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label == %@",
                                         "desktop-tab-", title)).firstMatch
    }

    private func appendToActiveDocument(_ text: String) {
        let field = requireDocument("the active desktop document")
        field.tap()
        app.typeKey(.downArrow, modifierFlags: .command)
        enter(text, in: field)
    }
#endif

#if os(iOS)
    private func swipeBack(distance: CGFloat = 0.73, startX: CGFloat = 2, startY: CGFloat? = nil, flick: Bool = false) {
        // Start on the WKWebView or list, above the keyboard and below the bars.
        let frame = app.frame
        let start = app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: startX, dy: startY ?? frame.height * 0.38))
        let end = start.withOffset(CGVector(dx: frame.width * distance, dy: 2))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: flick ? .fast : .slow,
                    thenHoldForDuration: flick ? 0 : 0.4)
    }

    func testBackSwipePreview() {
        executionTimeAllowance = 210
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true, awaitDailyEditor: false)
        tapControl("nav-notes")
        tapControl("create-note")
        let field = requireDocument("the parent note")
        field.tap()
        let title = "Маяк\nПлан"
        enter(title, in: field)
        assertDocument(title)
        swipeBack(distance: 0.46, startX: app.frame.width * 0.32)
        assertDocument(title)
        // Start beside the first grip with the caret on the second line.
        // WebKit can see pointerdown before the system recognises the edge.
        let grip = command("Блок: Маяк")
        require(grip, "the first line's grip")
        swipeBack(distance: 0.19, startY: grip.frame.midY - app.frame.minY)
        assertDocument(title)
        // No tap to refocus after cancellation.
        app.typeText("!")
        assertDocument(title + "!")
        capture("preview-back-cancel-light")

        tapControl("note-add")
        tapControl("note-add-child")
        let child = requireDocument("the new child")
        child.tap()
        enter("Этап", in: child)
        assertDocument("Этап")
        capture("preview-back-child-light")
        swipeBack()
        assertDocument(title + "!")
        capture("preview-back-parent-light")

        tapControl("note-more")
        require(control("note-history"), "note actions over the editor")
        swipeBack()
        assertHidden("create-note")
        if !control("note-history").isHittable { tapControl("note-more") }
        tapControl("note-history")
        tapControl("history-current")
        require(control("history-back"), "a single version in the preview")
        swipeBack()
        require(control("history-current"), "the versions list, one step back")
        capture("preview-back-versions-light")
        swipeBack()
        assertDocument(title + "!")
        swipeBack(flick: true)
        require(control("create-note"), "the original section")
        assertHidden("back-to-notes")
        capture("preview-back-library-light")
    }
#endif

    /// Exercise the connected rail and native mention picker with a disposable
    /// account on the simulator host. No provider traffic leaves this test.
    func testAgentConnectionPreview() {
        executionTimeAllowance = 180
        resetWorkspaceAfterTest = true
        app.launchEnvironment["DOOMPILE_REVIEW_STORAGE_KEY"] =
            "doompile:v2:https://preview.invalid:agents:" + UUID().uuidString.lowercased()
#if os(iOS)
        // On a cold Simulator the navigation bar can appear several seconds
        // before the Day editor and the account badge. Exercise a single tap
        // with both surfaces mounted, without retrying a missed gesture.
        launch(dark: true)
        let entry = app.buttons.matching(NSPredicate(
            format: "identifier == %@ AND label CONTAINS %@", "open-agents", "В работе"
        )).firstMatch
        require(entry, "the connected agent with a running task")
#else
        launch(dark: true, awaitDailyEditor: false)
        require(control("agent-quota"), "remaining subscription allowance")
#endif
        capture("preview-agents-entry-dark")
        tapControl("open-agents")
        require(control("agent-setup"), "the active permission set")
        let message = control("agent-message")
        require(message, "a composer alongside recent chats")
        capture("preview-agents-connected-dark")
        tapControl("agent-account")
        require(control("agent-provider-settings"), "the provider selector")
        capture("preview-agents-subscriptions-dark")
        tapControl("agent-account")
        tapControl("agent-plus")
        tapControl("agent-attach")
#if os(iOS)
        dismissKeyboardIntroduction()
#endif
        let note = "00000000-0000-4000-8000-000000000311"
        require(control("agent-mention-" + note), "an owned note in the picker")
        capture("preview-agents-mentions-dark")
        tapControl("agent-mention-" + note)
        require(control("agent-attachment-" + note), "a removable note in the draft")
        capture("preview-agents-attachment-dark")
        tapControl("agent-attachment-" + note)
        tapControl("agent-close")
    }

    /// Real document selection and the agent rail. This review account is
    /// offline, so no complaint or note content can leave the simulator.
    func testAgentPreview() {
        executionTimeAllowance = 180
        resetWorkspaceAfterTest = true
        launch(dark: false, reset: true, awaitDailyEditor: false)
        let agents = control("open-agents")
        require(agents, "the agent entry point")
        agents.tap()
        let settings = control("agent-settings")
        require(settings, "agent settings")
        capture("preview-agents-threads-light")
        settings.tap()
        require(control("agent-accounts"), "Codex connections")
        capture("preview-agents-settings-light")
#if os(iOS)
        swipeBack()
#else
        control("agent-back").tap()
#endif
        let report = control("agent-complaint")
        require(report, "private feedback")
        report.tap()
        require(control("agent-diagnostic"), "telemetry selection")
        capture("preview-agents-report-light")
#if os(iOS)
        swipeBack()
        require(control("agent-settings"), "the agent list after leaving the report")
        swipeBack()
        require(control("daily-composer"), "the Inbox beneath the agent panel")
#else
        control("agent-close").tap()
#endif
        app.terminate()

        launch(dark: true, awaitDailyEditor: false)
        control("nav-notes").tap()
        let create = control("create-note")
        require(create, "create a meeting note")
        create.tap()
        let field = requireDocument("the meeting editor")
        field.tap()
        let text = "С чистого листа\nОдна мысль. Одна заметка. И немного важного."
        enter(text, in: field)
        assertDocument(text)
#if os(iOS)
        field.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 100, dy: 100)).doubleTap()
        // After the theme change the first WebKit AX query on 52416125701
        // took 14.19 s. The selected word and this 80 × 44 switch were
        // already onscreen. Allow a second snapshot inside the test budget.
        let assign = app.switches.matching(NSPredicate(format: "label == %@", "Поручить агенту")).firstMatch
        require(assign, "the selection toolbar action", timeout: 32)
#else
        app.typeKey("a", modifierFlags: .command)
        let assign = command("Поручить агенту")
        require(assign, "the selection toolbar action")
#endif
        capture("preview-agents-selection-dark")
        assign.tap()
        let message = control("agent-message")
        require(message, "the annotation composer")
        capture("preview-agents-annotation-dark")
#if os(iOS)
        // Move from the WKWebView keyboard to the native composer. A nested
        // keyboard inset used to reserve space twice during this transition.
        let keyboard = app.keyboards.firstMatch
        let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !keyboard.exists }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 8), .completed)
        message.tap()
        let draft = "Make a list"
        enter(draft, in: message)
        XCTAssertTrue(keyboard.waitForExistence(timeout: 8))
        assertNativeDraftValue("agent-message", equals: draft, "Annotation draft", in: message)
        let send = control("agent-send")
        XCTAssertTrue(send.waitForExistence(timeout: 8))
        let gap = keyboard.frame.minY - send.frame.maxY
        capture("preview-agents-keyboard-dark")
        XCTAssertGreaterThanOrEqual(gap, -1, "The software keyboard covered the send button")
        XCTAssertLessThan(gap, 80, "Extra space above the software keyboard")
        XCTAssertLessThanOrEqual(message.frame.maxY, send.frame.minY + 1)
#endif
        control("agent-close").tap()
        assertDocument(text)
    }

    func testNavigationPreview() {
        resetWorkspaceAfterTest = true
#if os(iOS)
        // 172 s with cleanup on 51319633755. A cold keyboard AX snapshot
        // alone took another 14.3 s on 51402707723 after the theme switch.
        executionTimeAllowance = 210
#else
        executionTimeAllowance = 180
#endif
        launch(dark: false, reset: true)
#if os(macOS)
        require(control("create-note"), "the sidebar Create note button")
        require(control("desktop-toggle-sidebar"), "the desktop sidebar toggle")
        require(control("desktop-new-tab"), "the desktop document tab bar")
        XCTAssertLessThan(control("create-note").frame.midX, control("desktop-new-tab").frame.midX,
                          "The desktop sidebar must be beside the document workspace")
        capture("preview-desktop-daily-light")

        let firstTitle = "Первая заметка"
        let firstText = firstTitle + "\nТекст первого документа."
        let firstEdit = "\nПравка только первой заметки."
        control("create-note").tap()
        requireDocument("the first desktop note")
        document().tap()
        enter(firstText, in: document())
        assertDocument(firstText)
        let firstTab = desktopTab(titled: firstTitle)
        require(firstTab, "the first document tab")
        let firstID = String(firstTab.identifier.dropFirst("desktop-tab-".count))

        let secondTitle = "Вторая заметка"
        let secondText = secondTitle + "\nТекст второго документа."
        let secondEdit = "\nПравка только второй заметки."
        require(control("desktop-new-tab"), "the new document tab button")
        control("desktop-new-tab").tap()
        require(control("start-create"), "a new tab without an unsaved note")
        assertHidden("note-more")
        capture("preview-start-tab-light")
        tapControl("start-create")
        requireDocument("the second desktop note")
        document().tap()
        enter(secondText, in: document())
        assertDocument(secondText)
        let secondTab = desktopTab(titled: secondTitle)
        require(secondTab, "the second document tab")
        let secondID = String(secondTab.identifier.dropFirst("desktop-tab-".count))
        XCTAssertNotEqual(firstID, secondID, "Each open document must have its own note id")

        control("desktop-tab-\(firstID)").tap()
        assertDocument(firstText)
        appendToActiveDocument(firstEdit)
        assertDocument(firstText + firstEdit)
        control("desktop-tab-\(secondID)").tap()
        assertDocument(secondText)
        appendToActiveDocument(secondEdit)
        assertDocument(secondText + secondEdit)
        control("desktop-tab-\(firstID)").tap()
        assertDocument(firstText + firstEdit)
        waitForSaved()
        capture("preview-desktop-two-tabs-light")

        func assertInactiveDocument(_ context: String, file: StaticString = #filePath, line: UInt = #line) {
            let inactive = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                self.app.webViews.descendants(matching: .any)
                    .matching(NSPredicate(format: "label == %@", "Текст заметки"))
                    .allElementsBoundByIndex.allSatisfy { !$0.exists || !$0.isHittable }
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [inactive], timeout: 8), .completed,
                           "The base note editor must stop accepting interaction while \(context) is open",
                           file: file, line: line)
        }

        // Load the saved document as the host's initial HTML and reset the
        // repository checkpoint clock before editing it. A tab-only reopen
        // retains that clock and cannot guarantee a previous version yet.
        app.terminate()
        launch(dark: false)
        require(control("note-\(secondID)"), "the saved second note after relaunch")
        control("note-\(secondID)").tap()
        assertDocument(secondText + secondEdit)
        require(control("note-\(firstID)"), "the saved first note after relaunch")
        control("note-\(firstID)").tap()
        assertDocument(firstText + firstEdit)

        let changedTitle = firstTitle + " — временная правка"
        let changedText = changedTitle + "\nТекст первого документа." + firstEdit
        let firstDocument = document()
        firstDocument.tap()
        app.typeKey("a", modifierFlags: .command)
        enter(changedText, in: firstDocument)
        assertDocument(changedText)
        require(desktopTab(titled: changedTitle), "the changed first document title")
        waitForSaved()
        require(control("note-more"), "the first note actions before restoring")
        control("note-more").tap()
        require(control("note-history"), "the version history before restoring")
        control("note-history").tap()
        let previousVersion = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH %@ AND label ENDSWITH %@",
            "history-version-", ". " + firstTitle)).firstMatch
        require(previousVersion, "the exact initially loaded version")
        previousVersion.tap()
        let previousDocument = command("Текст версии")
        require(previousDocument, "the read-only initially loaded version")
        let previousVersionMatches = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard let value = previousDocument.value as? String else { return false }
            return self.normalized(value) == self.normalized(firstText + firstEdit)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [previousVersionMatches], timeout: 8), .completed,
                       "The archived version must match the host's exact initial document")
        assertInactiveDocument("History")
        capture("preview-desktop-history-restore-version-light")
        require(control("history-restore"), "the version Restore button")
        control("history-restore").tap()
        assertHidden("history-close")
        assertDocument(firstText + firstEdit)
        require(desktopTab(titled: firstTitle), "the restored original document title")
        capture("preview-desktop-history-initial-restored-light")

        require(control("note-more"), "the desktop note actions")
        control("note-more").tap()
        require(control("note-history"), "the note History action")
        control("note-history").tap()
        require(control("history-current"), "the current history version")
        require(control("history-close"), "the History close button")
        assertInactiveDocument("History")
        control("history-current").tap()
        let currentVersion = command("Текст версии")
        require(currentVersion, "the read-only current version")
        let currentVersionMatches = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard let value = currentVersion.value as? String else { return false }
            return self.normalized(value) == self.normalized(firstText + firstEdit)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [currentVersionMatches], timeout: 8), .completed,
                       "History must show the exact current first document")
        assertInactiveDocument("History")
        capture("preview-desktop-history-light")
        control("history-close").tap()
        assertHidden("history-close")
        assertDocument(firstText + firstEdit)
        capture("preview-desktop-history-restored-light")

        let search = control("desktop-search-input")
        require(search, "the sidebar search input")
        app.typeKey("k", modifierFlags: .command)
        require(control("desktop-close-search"), "Command-K opens the desktop search")
        let query = "Поиск для проверки"
        enter(query, in: search)
        assertInput("desktop-search-input", equals: query)
        require(control("desktop-close-search"), "the desktop search close button")
        assertInactiveDocument("Search")
        capture("preview-desktop-search-light")
        control("desktop-close-search").tap()
        assertHidden("desktop-close-search")
        assertDocument(firstText + firstEdit)
        capture("preview-desktop-search-restored-light")

        control("desktop-toggle-sidebar").tap()
        assertHidden("create-note")
        assertDocument(firstText + firstEdit)
        require(control("nav-tasks"), "a narrow rail still has the task shortcut")
        require(control("nav-profile"), "settings stay reachable when the tree is hidden")
        capture("preview-desktop-sidebar-collapsed-light")
        control("desktop-toggle-sidebar").tap()
        require(control("create-note"), "the restored sidebar")

        control("desktop-tab-\(secondID)").tap()
        assertDocument(secondText + secondEdit)
        require(control("desktop-close-tab-\(secondID)"), "the active tab Close button")
        control("desktop-close-tab-\(secondID)").tap()
        assertHidden("desktop-tab-\(secondID)")
        assertDocument(firstText + firstEdit)
        require(control("note-\(secondID)"), "the closed note in the sidebar")
        control("note-\(secondID)").tap()
        assertDocument(secondText + secondEdit)
        require(control("desktop-tab-\(firstID)"), "the retained first document tab")

        control("nav-profile").tap()
        require(control("settings-appearance"), "the profile page after leaving the document")
        capture("preview-navigation-profile-light")
        chooseAppearance(dark: true, review: true)
        capture("preview-navigation-profile-dark")
        tapControl("settings-agents")
        require(control("settings-complaint"), "agent and support actions")
        capture("preview-settings-agents-dark")
        tapControl("settings-back")
        control("desktop-tab-\(firstID)").tap()
        assertDocument(firstText + firstEdit)
        require(control("desktop-tab-\(secondID)"), "the second tab after changing appearance")
        capture("preview-desktop-two-tabs-dark")
        control("nav-daily").tap()
        require(control("daily-composer"), "Daily Inbox beside the document tabs")
        requireDocument("the desktop daily editor")
        let thought = "Мысль для дневного инбокса"
        control("daily-composer").tap()
        enter(thought, in: control("daily-composer"))
        require(control("send-capture"), "the desktop Send button")
        control("send-capture").tap()
        let captureRow = app.buttons.matching(NSPredicate(format: "label == %@", thought)).firstMatch
        require(captureRow, "the saved desktop quick capture")
        capture("preview-desktop-daily-dark")
        control("calendar-toggle").tap()
        require(control("next-month"), "the desktop month popover")
        require(control("date-\(dayKey())"), "today in the desktop month grid")
        let monthCalendar = Calendar(identifier: .gregorian)
        let monthFormatter = DateFormatter()
        monthFormatter.locale = Locale(identifier: "en_US_POSIX")
        monthFormatter.calendar = monthCalendar
        monthFormatter.dateFormat = "yyyy-MM-dd"
        var middle = monthCalendar.dateComponents([.year, .month], from: Date())
        middle.day = 15
        let currentMiddle = monthCalendar.date(from: middle)!
        let nextMiddle = monthCalendar.date(byAdding: .month, value: 1, to: currentMiddle)!
        capture("preview-desktop-calendar-expanded-dark")
        control("next-month").tap()
        require(control("date-\(monthFormatter.string(from: nextMiddle))"), "a date in the next displayed month")
        capture("preview-desktop-calendar-next-month-dark")
        control("previous-month").tap()
        require(control("date-\(monthFormatter.string(from: currentMiddle))"), "a date in the original displayed month")
        require(control("date-\(dayKey())"), "the restored current month date")
        control("date-\(dayKey())").tap()
        assertHidden("next-month")
#else
        let draft = "Черновик для дня"
        let composer = control("daily-composer")
        require(composer, "the quick capture input")
        composer.tap()
        enter(draft, in: composer)
        assertInput("daily-composer", equals: draft)

        control("nav-notes").tap()
        require(control("create-note"), "Notes after the page slide")
        capture("preview-navigation-notes-light")
        control("nav-tasks").tap()
        require(control("new-task"), "Task creation after the page slide")
        capture("preview-navigation-tasks-light")
        control("nav-daily").tap()
        require(control("daily-composer"), "Daily after the return slide")
        assertInput("daily-composer", equals: draft)
        capture("preview-navigation-daily-draft-light")

        let searchButton = control("nav-search")
        require(searchButton, "the search button used for profile pull")
        let pull = searchButton.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5))
        pull.press(forDuration: 0.1, thenDragTo: pull.withOffset(CGVector(dx: 150, dy: 0)),
                   withVelocity: .slow, thenHoldForDuration: 0.7)
        require(control("nav-profile"), "the profile tab revealed by pulling")
        capture("preview-navigation-profile-revealed-light")
        control("nav-profile").tap()
        require(control("settings-appearance"), "the revealed profile page")
        capture("preview-navigation-profile-light")
        chooseAppearance(dark: true, review: true)
        capture("preview-navigation-profile-dark")
        tapControl("settings-agents")
        require(control("settings-complaint"), "agent and support actions")
        capture("preview-settings-agents-dark")
        swipeBack()
        require(control("settings-appearance"), "return to profile by edge swipe")
        tapControl("agentic-search-open")
        require(control("agentic-search-provider-system"), "Safari search providers")
        capture("preview-settings-safari-dark")
        tapControl("agentic-search-back")
        for attempt in 1...3 {
            tapControl("nav-search")
            tapControl("search-close")
            let profile = control("nav-profile")
            require(profile, "the current profile after closing search")
            let restored = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                profile.isSelected && profile.frame.width >= 44 && self.app.frame.contains(profile.frame)
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [restored], timeout: 8), .completed)
            XCTAssertEqual(profile.label, "Профиль")
            require(control("settings-appearance"), "still on the same profile")
            capture("preview-profile-from-search-\(attempt)-dark")
        }

        control("nav-notes").tap()
        require(control("create-note"), "Notes after closing the profile tab")
        assertHidden("nav-profile")
        control("nav-search").tap()
        let search = app.textFields.matching(identifier: "search-input").firstMatch
        require(search, "the expanded navigation search input", timeout: 25)
        XCTAssertFalse(control("open-preferences").exists)
        capture("preview-navigation-empty-search-dark")
        enter("заметка", in: search)
        assertInput("search-input", equals: "заметка")
        XCTAssertGreaterThan(search.frame.width, app.frame.width * 0.45,
                             "Search must expand across the navigation bar")
        assertHidden("nav-notes")
        require(control("search-close"), "the expanded search Close button")
        capture("preview-navigation-search-dark")
        swipeBack()
        assertHidden("search-input")
        require(control("create-note"), "the previous Notes page after closing search")
        capture("preview-navigation-search-closed-dark")
        control("nav-daily").tap()
        require(control("daily-composer"), "Daily after closing search")
        assertInput("daily-composer", equals: draft)
        capture("preview-navigation-daily-draft-dark")
#endif
    }
}
