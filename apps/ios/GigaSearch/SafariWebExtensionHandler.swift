import Foundation
import SafariServices

/// Shares the host's provider choice without launching the containing app.
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
#if os(macOS)
    private let defaults = UserDefaults(suiteName: Bundle.main.object(forInfoDictionaryKey: "DoompileAppGroup") as? String ?? "group.app.doompile")
#else
    private let defaults = UserDefaults(suiteName: "group.app.doompile")
#endif
    private let providers: Set<String> = ["system", "chatgpt", "claude", "perplexity", "google", "yandex", "alice", "giga"]

    func beginRequest(with context: NSExtensionContext) {
        guard let item = context.inputItems.first as? NSExtensionItem,
              let message = item.userInfo?[SFExtensionMessageKey] as? [String: Any] else {
            context.completeRequest(returningItems: nil)
            return
        }

        let response: [String: Any]
        switch message["action"] as? String {
        case "getSettings":
            response = settings()
        case "setProvider":
            if let provider = message["provider"] as? String, providers.contains(provider) {
                defaults?.set(provider, forKey: "agenticSearch.provider")
                defaults?.set(Date().timeIntervalSince1970 * 1000, forKey: "agenticSearch.updatedAt")
                defaults?.synchronize()
                response = settings()
            } else {
                response = ["error": "INVALID_SEARCH_PROVIDER"]
            }
        default:
            response = ["error": "UNKNOWN_ACTION"]
        }

        let reply = NSExtensionItem()
        reply.userInfo = [SFExtensionMessageKey: response]
        context.completeRequest(returningItems: [reply])
    }

    private func settings() -> [String: Any] {
        let provider = defaults?.string(forKey: "agenticSearch.provider") ?? "system"
        return [
            "provider": providers.contains(provider) ? provider : "system",
            "updatedAt": defaults?.double(forKey: "agenticSearch.updatedAt") ?? 0,
        ]
    }
}
