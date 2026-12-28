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
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1120, height: 780), styleMask: [.titled, .resizable, .closable, .miniaturizable, .fullSizeContentView], backing: .buffered, defer: false)
        // One coordinate space for the AppKit pointer and the Fabric root.
        // Leave the native traffic lights, fullscreen and system window menu intact.
        window.title = "Doompile"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.tabbingMode = .disallowed
        window.acceptsMouseMovedEvents = true
        window.minSize = NSSize(width: 480, height: 480)
        window.contentView = root
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.setFrameAutosaveName("DoompileNotesWindow")
        window.center()
        self.window = window
        createMenu()
        InboxRoutes.shared.updateApplication = { [weak self] in
            guard let updater = self?.updater, updater.updater.canCheckForUpdates else { return false }
            updater.checkForUpdates(nil)
            return true
        }
        InboxRoutes.shared.changeShortcuts = { [weak self] keys in
            guard let self, keys.keys.allSatisfy({ ["search", "new-note", "photo", "meeting", "capture"].contains($0) }),
                  keys.values.allSatisfy({ value in
                      value.count == 1 && "ABCDEFGHIJKLMNOPRSTUVWXY".contains(value)
                  }) else { return false }
            var chords = keys
            chords["photo"] = chords["photo"] ?? "P"
            chords["meeting"] = chords["meeting"] ?? "M"
            guard Set(chords.values).count == chords.count else { return false }
            self.createMenu(custom: keys)
            return true
        }
        // A focused web editor may handle backtab before the menu sees it.
        // Own only Control-Tab and Control-Shift-Tab in the document window.
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let window = self?.window, event.window === window else { return event }
            let modifiers = event.modifierFlags.intersection([.command, .option, .control, .shift])
            if event.keyCode == 48, modifiers == .control || modifiers == [.control, .shift] {
                InboxRoutes.shared.open(modifiers.contains(.shift) ? "previous-tab" : "next-tab")
                return nil
            }
            // Menus can be open while the first responder still belongs
            // to a WKWebView. Let native controls process Escape too.
            if event.keyCode == 53, modifiers.isEmpty, !event.isARepeat {
                InboxRoutes.shared.onOpen?("escape")
            }
            return event
        }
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

    private func createMenu(custom: [String: String] = [:]) {
        let bar = NSMenu()
        func shortcut(_ menu: NSMenu, _ title: String, _ action: String, _ key: String,
                      _ modifiers: NSEvent.ModifierFlags = .command) {
            let item = menu.addItem(withTitle: title, action: #selector(performShortcut(_:)), keyEquivalent: custom[action]?.lowercased() ?? key)
            item.keyEquivalentModifierMask = custom[action] == nil ? modifiers : [.command, .shift]
            item.representedObject = action
            item.target = self
        }
        let appMenu = NSMenu()
        let appItem = NSMenuItem()
        appItem.submenu = appMenu
        bar.addItem(appItem)
        appMenu.addItem(withTitle: "О Doompile", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        shortcut(appMenu, "Настройки…", "profile", ",")
        let updateItem = appMenu.addItem(withTitle: "Проверить обновления…", action: #selector(checkForUpdates), keyEquivalent: "")
        updateItem.target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Завершить Doompile", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let notes = NSMenu(title: "Заметки")
        let notesItem = NSMenuItem(title: "Заметки", action: nil, keyEquivalent: "")
        notesItem.submenu = notes
        bar.addItem(notesItem)
        shortcut(notes, "Быстрая заметка", "capture", "n")
        shortcut(notes, "Новая вкладка", "new-note", "t")
        shortcut(notes, "Добавить фото…", "photo", "p", [.command, .shift])
        shortcut(notes, "Новая встреча", "meeting", "m", [.command, .shift])
        notes.addItem(.separator())
        shortcut(notes, "Найти…", "search", "k")
        shortcut(notes, "Закрыть вкладку", "close-tab", "w")
        let edit = NSMenu(title: "Правка")
        let editItem = NSMenuItem(title: "Правка", action: nil, keyEquivalent: "")
        editItem.submenu = edit
        bar.addItem(editItem)
        for (title, selector, key) in [
            ("Отменить", "undo:", "z"), ("Повторить", "redo:", "Z"),
            ("Вырезать", "cut:", "x"), ("Скопировать", "copy:", "c"),
            ("Вставить", "paste:", "v"), ("Выбрать всё", "selectAll:", "a"),
        ] { edit.addItem(withTitle: title, action: Selector(selector), keyEquivalent: key) }
        let view = NSMenu(title: "Вид")
        let viewItem = NSMenuItem(title: "Вид", action: nil, keyEquivalent: "")
        viewItem.submenu = view
        bar.addItem(viewItem)
        shortcut(view, "Daily Inbox", "daily", "1")
        shortcut(view, "Задачи", "tasks", "2")
        shortcut(view, "Библиотека", "notes", "3")
        view.addItem(.separator())
        shortcut(view, "Показать или скрыть боковую панель", "sidebar", "\\")
        shortcut(view, "Следующая вкладка", "next-tab", "\t", [.control])
        shortcut(view, "Предыдущая вкладка", "previous-tab", "\t", [.control, .shift])
        NSApp.mainMenu = bar
    }
}

private final class ReactDelegate: RCTDefaultReactNativeFactoryDelegate {
    override func sourceURL(for bridge: RCTBridge) -> URL? { bundleURL() }
    override func bundleURL() -> URL? { Bundle.main.url(forResource: "main", withExtension: "jsbundle", subdirectory: "Bundle") }
}
