import UIKit
import UserNotifications
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
@MainActor
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private var reactDelegate: ReactDelegate?
    private var reactFactory: RCTReactNativeFactory?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = InboxRoutes.shared
        DoompileWatchTransport.shared.start()
        let delegate = ReactDelegate()
        delegate.dependencyProvider = RCTAppDependencyProvider()
        let factory = RCTReactNativeFactory(delegate: delegate)
        reactDelegate = delegate
        reactFactory = factory
        let window = UIWindow(frame: UIScreen.main.bounds)
        self.window = window
        let arguments = ProcessInfo.processInfo.arguments
        var props: [String: Any] = [
            "apiOrigin": Bundle.main.object(forInfoDictionaryKey: "DoompilePublicURL") as? String ?? "",
            "reviewMode": arguments.contains("--doompile-review"),
            "reviewReset": arguments.contains("--doompile-reset"),
        ]
        if ProcessInfo.processInfo.environment["DOOMPILE_UI_TESTING"] == "1",
           let key = ProcessInfo.processInfo.environment["DOOMPILE_REVIEW_STORAGE_KEY"] {
            props["reviewStorageKey"] = key
        }
        if arguments.contains("--doompile-dark") { window.overrideUserInterfaceStyle = .dark }
        if arguments.contains("--doompile-light") { window.overrideUserInterfaceStyle = .light }
        factory.startReactNative(withModuleName: "Doompile", in: window, initialProperties: props, launchOptions: launchOptions)
        if let shortcut = launchOptions?[.shortcutItem] as? UIApplicationShortcutItem, handle(shortcut) {
            // The cold-start action is already queued. Do not deliver it twice.
            return false
        }
        return true
    }

    private func handle(_ item: UIApplicationShortcutItem) -> Bool {
        guard let action = ["capture", "photo", "meeting"].first(where: { item.type == "app.doompile." + $0 }) else { return false }
        InboxRoutes.shared.open(action)
        return true
    }

    func application(_ application: UIApplication, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        completionHandler(handle(shortcutItem))
    }

    func application(_ application: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        RCTLinkingManager.application(application, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        RCTLinkingManager.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }
}

private final class ReactDelegate: RCTDefaultReactNativeFactoryDelegate {
    override func sourceURL(for bridge: RCTBridge) -> URL? { bundleURL() }
    override func bundleURL() -> URL? {
        // Simulator validation and release both run the immutable bundled app.
        Bundle.main.url(forResource: "main", withExtension: "jsbundle", subdirectory: "Bundle")
    }
}
