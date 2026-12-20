import Foundation
import UIKit
import WatchConnectivity

/// WCSession files must be moved out of the temporary receive directory before
/// didReceive returns. The acknowledgement waits for the JS repository flush.
final class DoompileWatchTransport: NSObject, WCSessionDelegate {
    static let shared = DoompileWatchTransport()
    private let store = AudioRecordingStore.shared
    private var session: WCSession?
    private let delivery = DispatchQueue(label: "Doompile.WatchDelivery", qos: .utility)
    private var replies = AudioRecordingStore.WatchReplies()
    private override init() { super.init() }
    func start() {
        guard WCSession.isSupported(), session == nil else { return }
        NotificationCenter.default.addObserver(self, selector: #selector(resumed(_:)),
            name: UIApplication.didBecomeActiveNotification, object: nil)
        let value = WCSession.default; value.delegate = self; session = value; value.activate()
    }
    func configureAccount(_ userId: String, apiOrigin: String) {
        start()
        guard let session, session.activationState == .activated else { return }
        // Only non-secret identity travels to the Watch; recording journals are
        // bound to the account present when recording started, including offline.
        try? session.updateApplicationContext(["userId": userId, "apiOrigin": apiOrigin])
        flushReplies()
    }
    func importFinished(_ id: String, succeeded: Bool) {
        guard let item = store.metadata(id), item["source"] as? String == "watch",
              let owner = item["userId"] as? String, owner == store.account["userId"],
              let origin = item["apiOrigin"] as? String, origin == store.account["apiOrigin"] else { return }
        if succeeded { replies.verified(id) }
        else { replies.refuse(id, in: store) }
        flushReplies()
    }
    @objc private func resumed(_ notification: Notification) { flushReplies() }
    private func flushReplies() {
        guard let session else { return }
        let outstanding = session.activationState == .activated ? session.outstandingUserInfoTransfers.map(\.userInfo) : nil
        for reply in replies.drain(store, outstanding: outstanding) {
            session.transferUserInfo(reply)
        }
    }
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        guard activationState == .activated else { return }
        DispatchQueue.main.async {
            self.replies.activated()
            self.configureAccount(self.store.account["userId"] ?? "", apiOrigin: self.store.account["apiOrigin"] ?? "")
        }
    }
    func session(_ session: WCSession, didFinish userInfoTransfer: WCSessionUserInfoTransfer, error: Error?) {
        DispatchQueue.main.async {
            let retry = self.replies.finished(userInfoTransfer.userInfo, succeeded: error == nil, in: self.store)
            if let retry {
                DispatchQueue.main.asyncAfter(deadline: .now() + retry) {
                    self.flushReplies()
                }
            } else if error == nil {
                // A new import can replace a refusal while WCSession owns it.
                self.flushReplies()
            }
        }
    }
    func sessionReachabilityDidChange(_ session: WCSession) {
        if session.isReachable { DispatchQueue.main.async { self.flushReplies() } }
    }
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }
    func session(_ session: WCSession, didReceive file: WCSessionFile) {
        guard let metadata = file.metadata, let id = metadata["id"] as? String,
              UUID(uuidString: id) != nil else { return }
        let reject = {
            DispatchQueue.main.async {
                self.replies.refuse(id, in: self.store)
                self.flushReplies()
            }
        }
        let staging: AudioRecordingStore.WatchFile
        do { staging = try store.stageWatchFile(file.fileURL, moving: true) }
        catch { reject(); return }
        let receive = {
            do {
                try self.store.receive(staging, metadata: metadata)
                DispatchQueue.main.async {
                    self.replies.verified(id)
                    self.flushReplies()
                }
            } catch { reject() }
        }
        if Thread.isMainThread { delivery.async(execute: receive) } else { receive() }
    }
}
