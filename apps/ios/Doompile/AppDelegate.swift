import UIKit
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
        let delegate = ReactDelegate()
        delegate.dependencyProvider = RCTAppDependencyProvider()
        let factory = RCTReactNativeFactory(delegate: delegate)
        reactDelegate = delegate
        reactFactory = factory
        let window = UIWindow(frame: UIScreen.main.bounds)
        self.window = window
        let arguments = ProcessInfo.processInfo.arguments
        let props: [String: Any] = [
            "apiOrigin": Bundle.main.object(forInfoDictionaryKey: "DoompilePublicURL") as? String ?? "",
            "reviewMode": arguments.contains("--doompile-review"),
            "reviewReset": arguments.contains("--doompile-reset"),
        ]
        if arguments.contains("--doompile-dark") { window.overrideUserInterfaceStyle = .dark }
        if arguments.contains("--doompile-light") { window.overrideUserInterfaceStyle = .light }
        factory.startReactNative(withModuleName: "Doompile", in: window, initialProperties: props, launchOptions: launchOptions)
        return true
    }
}

private final class ReactDelegate: RCTDefaultReactNativeFactoryDelegate {
    override func sourceURL(for bridge: RCTBridge) -> URL? { bundleURL() }
    override func bundleURL() -> URL? {
        // Simulator validation and release both run the immutable bundled app.
        Bundle.main.url(forResource: "main", withExtension: "jsbundle", subdirectory: "Bundle")
    }
}
