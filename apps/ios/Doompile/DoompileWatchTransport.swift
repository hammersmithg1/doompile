import Foundation
import WatchConnectivity

/// WCSession files must be moved out of the temporary receive directory before
/// didReceive returns. The acknowledgement waits for the JS repository flush.
final class DoompileWatchTransport: NSObject, WCSessionDelegate {
    static let shared = DoompileWatchTransport()
    private let store = AudioRecordingStore.shared
    private var session: WCSession?
    private override init() { super.init() }
    func start() {
        guard WCSession.isSupported(), session == nil else { return }
        let value = WCSession.default; value.delegate = self; session = value; value.activate()
    }
    func configureAccount(_ userId: String, apiOrigin: String) {
        start()
        guard let session, session.activationState == .activated else { return }
        // Only non-secret identity travels to the Watch; recording journals are
        // bound to the account present when recording started, including offline.
        try? session.updateApplicationContext(["userId": userId, "apiOrigin": apiOrigin])
    }
    func acknowledge(_ id: String) {
        guard let item = store.metadata(id), item["source"] as? String == "watch", item["imported"] as? Bool == true else { return }
        guard let session, session.activationState == .activated else { return }
        session.transferUserInfo(["type": "recordingAcknowledged", "id": id])
    }
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        guard activationState == .activated else { return }
        DispatchQueue.main.async { self.configureAccount(self.store.account["userId"] ?? "", apiOrigin: self.store.account["apiOrigin"] ?? "") }
    }
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }
    func session(_ session: WCSession, didReceive file: WCSessionFile) {
        guard let metadata = file.metadata else { return }
        let receive = {
            do {
                try self.store.receive(file.fileURL, metadata: metadata)
                if let id = metadata["id"] as? String { self.acknowledge(id) }
            } catch {
                // Transport delivery is not an acknowledgement of durable local
                // storage. Let the Watch retain its original and show a retry.
                if let id = metadata["id"] as? String, AudioRecordingStore.validID(id), session.activationState == .activated {
                    session.transferUserInfo(["type": "recordingTransferFailed", "id": id])
                }
            }
        }
        if Thread.isMainThread { receive() } else { DispatchQueue.main.sync(execute: receive) }
    }
}
