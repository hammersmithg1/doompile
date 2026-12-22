import AppKit
import UserNotifications
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import Sparkle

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

    func applicationWillFinishLaunching(_ notification: Notification) {
        UNUserNotificationCenter.current().delegate = InboxRoutes.shared
        NSAppleEventManager.shared().setEventHandler(self, andSelector: #selector(handleURLEvent(_:withReplyEvent:)), forEventClass: AEEventClass(kInternetEventClass), andEventID: AEEventID(kAEGetURL))
    }

    @objc private func handleURLEvent(_ event: NSAppleEventDescriptor, withReplyEvent reply: NSAppleEventDescriptor) {
        // A cold launch reaches the delegate before React has a URL listener.
        if let value = event.paramDescriptor(forKeyword: AEKeyword(keyDirectObject))?.stringValue,
           let url = URL(string: value),
           (url.scheme == "doompile" && ["note", "notes"].contains(url.host ?? "")) || url.path.hasPrefix("/notes/") {
            InboxRoutes.shared.open("link:" + value)
        } else {
            RCTLinkingManager.getUrlEventHandler(event, withReplyEvent: reply)
        }
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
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
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window?.makeKeyAndOrderFront(nil)
        return true
    }

    @objc private func checkForUpdates() { updater?.checkForUpdates(nil) }

    @objc private func performShortcut(_ sender: NSMenuItem) {
        guard let action = sender.representedObject as? String else { return }
        window?.makeKeyAndOrderFront(nil)
        InboxRoutes.shared.open(action)
    }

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
        let notes = NSMenu(title: "Заметки")
        let notesItem = NSMenuItem(title: "Заметки", action: nil, keyEquivalent: "")
        notesItem.submenu = notes
        bar.addItem(notesItem)
        for (title, action, key) in [
            ("Быстрая заметка", "capture", "n"), ("Добавить фото…", "photo", "p"),
            ("Новая встреча", "meeting", "m"), ("Найти…", "search", "k"),
        ] {
            let item = notes.addItem(withTitle: title, action: #selector(performShortcut(_:)), keyEquivalent: key)
            item.keyEquivalentModifierMask = ["meeting", "photo"].contains(action) ? [.command, .shift] : [.command]
            item.representedObject = action
            item.target = self
        }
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
