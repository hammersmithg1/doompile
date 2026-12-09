import AppKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import Sparkle
import SafariServices

@main
@MainActor
struct DoompileApplication {
    static func main() {
        let application = NSApplication.shared
        let delegate = AppDelegate()
        application.delegate = delegate
        application.setActivationPolicy(.regular)
        application.run()
        withExtendedLifetime(delegate) {}
    }
}

@MainActor
private final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var window: NSWindow?
    private var delegate: ReactDelegate?
    private var factory: RCTReactNativeFactory?
    private var updater: SPUStandardUpdaterController?
    private var pendingSearchSetup: URL?

    func applicationWillFinishLaunching(_ notification: Notification) {
        NSAppleEventManager.shared().setEventHandler(self, andSelector: #selector(handleURLEvent(_:withReplyEvent:)), forEventClass: AEEventClass(kInternetEventClass), andEventID: AEEventID(kAEGetURL))
    }

    @objc private func handleURLEvent(_ event: NSAppleEventDescriptor, withReplyEvent reply: NSAppleEventDescriptor) {
        if let value = event.paramDescriptor(forKeyword: AEKeyword(keyDirectObject))?.stringValue,
           let url = URL(string: value), url.scheme?.lowercased() == "doompile",
           url.host?.lowercased() == "agentic-search" {
            // This entry point needs no Doompile account. Safari still asks
            // the user to enable the installed extension and grant its sites.
            if window == nil { pendingSearchSetup = url }
            else { openSearchSetup(url) }
            return
        }
        RCTLinkingManager.getUrlEventHandler(event, withReplyEvent: reply)
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func openSearchSetup(_ url: URL) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.user == nil, components.password == nil, components.port == nil,
              components.fragment == nil, components.path.isEmpty || components.path == "/" else { return }
        let parameters = components.queryItems ?? []
        guard parameters.count <= 1, parameters.allSatisfy({ $0.name == "provider" }) else { return }
        if let item = parameters.first {
            let providers = ["system", "chatgpt", "claude", "perplexity", "google", "yandex", "alice", "giga"]
            guard let provider = item.value, providers.contains(provider) else { return }
            let group = Bundle.main.object(forInfoDictionaryKey: "DoompileAppGroup") as? String ?? "group.app.doompile"
            let defaults = UserDefaults(suiteName: group)
            defaults?.set(provider, forKey: "agenticSearch.provider")
            defaults?.set(Date().timeIntervalSince1970 * 1000, forKey: "agenticSearch.updatedAt")
            defaults?.synchronize()
        }
        SFSafariApplication.showPreferencesForExtension(withIdentifier: "app.doompile.macos.safari") { error in
            guard error != nil else { return }
            DispatchQueue.main.async {
                NSApp.activate(ignoringOtherApps: true)
                let alert = NSAlert()
                alert.messageText = "Откройте настройки Safari"
                alert.informativeText = "Safari → Настройки → Расширения → Agentic Search. Включите расширение и разрешите доступ ко всем сайтам."
                alert.addButton(withTitle: "Понятно")
                alert.runModal()
            }
        }
    }

    func application(_ application: NSApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([NSUserActivityRestoring]) -> Void) -> Bool {
        guard userActivity.activityType == NSUserActivityTypeBrowsingWeb, let url = userActivity.webpageURL else { return false }
        let event = NSAppleEventDescriptor(eventClass: AEEventClass(kInternetEventClass), eventID: AEEventID(kAEGetURL), targetDescriptor: nil, returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
        event.setParam(NSAppleEventDescriptor(string: url.absoluteString), forKeyword: AEKeyword(keyDirectObject))
        handleURLEvent(event, withReplyEvent: .null())
        return true
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("--doompile-dark") { NSApp.appearance = NSAppearance(named: .darkAqua) }
        if arguments.contains("--doompile-light") { NSApp.appearance = NSAppearance(named: .aqua) }
        let delegate = ReactDelegate()
        delegate.dependencyProvider = RCTAppDependencyProvider()
        let factory = RCTReactNativeFactory(delegate: delegate)
        self.delegate = delegate
        self.factory = factory
        var props: [String: Any] = [
            "apiOrigin": Bundle.main.object(forInfoDictionaryKey: "DoompilePublicURL") as? String ?? "",
            "reviewMode": arguments.contains("--doompile-review"),
            "reviewReset": arguments.contains("--doompile-reset"),
        ]
        let isUITesting = ProcessInfo.processInfo.environment["DOOMPILE_UI_TESTING"] == "1"
        if isUITesting, let key = ProcessInfo.processInfo.environment["DOOMPILE_REVIEW_STORAGE_KEY"] {
            props["reviewStorageKey"] = key
        }
        let root = factory.rootViewFactory.view(withModuleName: "Doompile", initialProperties: props)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1120, height: 780), styleMask: [.titled, .resizable, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "Doompile"
        window.minSize = NSSize(width: 480, height: 480)
        window.contentView = root
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.setFrameAutosaveName("DoompileNotesWindow")
        window.center()
        self.window = window
        createMenu()
        if !arguments.contains("--doompile-review"), !isUITesting, Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") != nil {
            updater = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if let url = pendingSearchSetup {
            pendingSearchSetup = nil
            openSearchSetup(url)
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window?.makeKeyAndOrderFront(nil)
        return true
    }

    @objc private func checkForUpdates() { updater?.checkForUpdates(nil) }

    private func createMenu() {
        let bar = NSMenu()
        let appMenu = NSMenu()
        let appItem = NSMenuItem()
        appItem.submenu = appMenu
        bar.addItem(appItem)
        appMenu.addItem(withTitle: "О Doompile", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        let updateItem = appMenu.addItem(withTitle: "Проверить обновления…", action: #selector(checkForUpdates), keyEquivalent: "")
        updateItem.target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Завершить Doompile", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "Правка")
        let editItem = NSMenuItem(title: "Правка", action: nil, keyEquivalent: "")
        editItem.submenu = edit
        bar.addItem(editItem)
        for (title, selector, key) in [
            ("Отменить", "undo:", "z"), ("Повторить", "redo:", "Z"),
            ("Вырезать", "cut:", "x"), ("Скопировать", "copy:", "c"),
            ("Вставить", "paste:", "v"), ("Выбрать всё", "selectAll:", "a"),
        ] { edit.addItem(withTitle: title, action: Selector(selector), keyEquivalent: key) }
        NSApp.mainMenu = bar
    }
}

private final class ReactDelegate: RCTDefaultReactNativeFactoryDelegate {
    override func sourceURL(for bridge: RCTBridge) -> URL? { bundleURL() }
    override func bundleURL() -> URL? { Bundle.main.url(forResource: "main", withExtension: "jsbundle", subdirectory: "Bundle") }
}
