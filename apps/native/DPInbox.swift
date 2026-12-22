import Foundation
import React
import UserNotifications
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Keep a cold-start shortcut until the workspace has loaded the local account.
final class InboxRoutes: NSObject, UNUserNotificationCenterDelegate {
    static let shared = InboxRoutes()
    static let prefix = "doompile.calendar."
    private var pending: String?
    var onOpen: ((String) -> Void)? {
        didSet {
            if let action = pending, let onOpen {
                pending = nil
                onOpen(action)
            }
        }
    }

    func open(_ action: String) {
        if let onOpen { onOpen(action) }
        else { pending = action }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completion: @escaping () -> Void) {
        let request = response.notification.request
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              request.identifier.hasPrefix(Self.prefix),
              let date = request.content.userInfo["date"] as? String else { completion(); return }
        DispatchQueue.main.async {
            #if os(macOS)
            NSApp.windows.first(where: { $0.canBecomeMain })?.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            #endif
            self.open("day:" + date)
            completion()
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completion: @escaping (UNNotificationPresentationOptions) -> Void) {
        completion([.banner, .sound])
    }
}

@objc(DPInbox)
final class DPInbox: RCTEventEmitter {
    @objc(copyNoteLink:resolver:rejecter:)
    func copyNoteLink(_ link: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        #if os(macOS)
        let board = NSPasteboard.general
        board.clearContents()
        guard board.setString(link, forType: .string) else {
            reject("clipboard", "Не удалось скопировать ссылку", nil)
            return
        }
        #else
        UIPasteboard.general.string = link
        #endif
        resolve(true)
    }

    override func supportedEvents() -> [String]! { ["DoompileOpenInbox"] }

    override func startObserving() {
        InboxRoutes.shared.onOpen = { [weak self] action in
            self?.sendEvent(withName: "DoompileOpenInbox", body: action)
        }
    }

    override func stopObserving() { InboxRoutes.shared.onOpen = nil }

    @objc func requestAlerts(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, error in
            if let error { reject("notification_error", "Не удалось запросить разрешение.", error) }
            else { resolve(granted) }
        }
    }

    // Only the time of a meeting appears on the lock screen. No title or note
    // text crosses this bridge. Unrelated notification identifiers stay intact.
    @objc func replaceAlerts(_ items: NSArray, resolver resolve: @escaping RCTPromiseResolveBlock,
                             rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let rows = items as? [[String: Any]], rows.count <= 48 else {
            reject("notification_error", "Проверь расписание.", nil); return
        }
        let center = UNUserNotificationCenter.current()
        Task {
            let status = await center.notificationSettings().authorizationStatus
            let allowed = status == .authorized || status == .provisional
            let requests = await center.pendingNotificationRequests()
            let old = Set(requests.map(\.identifier).filter { $0.hasPrefix(InboxRoutes.prefix) })
            var desired: [UNNotificationRequest] = []
            if allowed {
                for row in rows {
                    guard let key = row["key"] as? String, let date = row["date"] as? String,
                          let time = row["time"] as? String, let fire = row["at"] as? NSNumber else { continue }
                    let target = Date(timeIntervalSince1970: fire.doubleValue / 1000)
                    if target <= Date() { continue }
                    let moment = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day, .hour, .minute], from: target)
                    let content = UNMutableNotificationContent()
                    content.title = "Встреча в " + time
                    content.body = "Открой день, чтобы посмотреть повестку."
                    content.sound = .default
                    content.userInfo = ["date": date]
                    let trigger = UNCalendarNotificationTrigger(dateMatching: moment, repeats: false)
                    desired.append(UNNotificationRequest(identifier: InboxRoutes.prefix + key, content: content, trigger: trigger))
                }
            }
            let remove = old.subtracting(desired.map(\.identifier))
            if !remove.isEmpty { center.removePendingNotificationRequests(withIdentifiers: Array(remove)) }
            do {
                for request in desired where !old.contains(request.identifier) {
                    try await center.add(request)
                }
                resolve(allowed)
            } catch { reject("notification_error", "Не удалось обновить напоминания.", error) }
        }
    }
}
