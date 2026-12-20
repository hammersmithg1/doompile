import Foundation
import Combine
import WatchConnectivity
import WatchKit

final class WatchRecordingModel: NSObject, ObservableObject, WCSessionDelegate {
    static let shared = WatchRecordingModel()
    @Published private(set) var recording: [String: Any]?
    @Published private(set) var pending: [[String: Any]] = []
    @Published private var issue: String?
    @Published private var unreadable = false
    private(set) var error: String? {
        get { issue ?? (unreadable ? "Не удалось прочитать все записи. Проверь свободное место и открой приложение снова." : nil) }
        set { issue = newValue }
    }
    @Published private(set) var starting = false
    private let store = AudioRecordingStore.shared
    private var session: WCSession?
    private var recordingRequested = false
    private var contentObservation: NSKeyValueObservation?
    private var connectivityWaiters: [UUID: CheckedContinuation<Void, Never>] = [:]
    private override init() {
        super.init()
        store.onChange = { [weak self] in
            guard let self else { return }
            let previous = self.recording?["id"] as? String
            self.refresh()
            if let previous, self.recording == nil {
                self.error = self.pending.first { $0["id"] as? String == previous }?["error"] as? String
                self.queueFinished()
            }
        }
        refresh()
        if WCSession.isSupported() {
            let value = WCSession.default; value.delegate = self; session = value
            contentObservation = value.observe(\.hasContentPending, options: [.new]) { [weak self] _, _ in
                DispatchQueue.main.async { self?.completeConnectivityIfReady() }
            }
            value.activate()
        }
    }
    @MainActor func handleBackgroundConnectivity() async {
        let id = UUID()
        await withTaskCancellationHandler(operation: {
            await withCheckedContinuation { continuation in
                connectivityWaiters[id] = continuation
                if Task.isCancelled { completeConnectivityWaiter(id) }
                else { completeConnectivityIfReady() }
            }
        }, onCancel: {
            DispatchQueue.main.async { self.completeConnectivityWaiter(id) }
        })
    }
    private func completeConnectivityWaiter(_ id: UUID) { connectivityWaiters.removeValue(forKey: id)?.resume() }
    private func completeConnectivityIfReady() {
        guard session == nil || (session?.activationState == .activated && session?.hasContentPending == false) else { return }
        let waiting = connectivityWaiters; connectivityWaiters.removeAll()
        waiting.values.forEach { $0.resume() }
    }
    private func refresh() {
        recording = store.snapshot()
        let batch = store.readPending()
        pending = batch.records
        unreadable = batch.unreadable
    }
    func begin() {
        guard recording == nil, !starting else { return }
        starting = true; error = nil
        var options: [String: Any] = ["id": UUID().uuidString.lowercased(), "kind": "meeting", "dailyDate": AudioRecordingStore.localDate()]
        store.account.forEach { options[$0.key] = $0.value }
        store.start(options) { result in
            self.starting = false
            switch result {
            case .success: WKInterfaceDevice.current().play(.start)
            case .failure(let error):
                self.error = (error as NSError).domain == "DoompileRecording"
                    ? error.localizedDescription : "Не удалось начать запись. Проверь микрофон и свободное место."
                WKInterfaceDevice.current().play(.failure)
            }
            self.refresh()
        }
    }
    func finish() {
        defer { refresh() }
        do { _ = try store.stop(); WKInterfaceDevice.current().play(.stop) }
        catch { self.error = error.localizedDescription }
    }
    func retryTransfers() { error = nil; queueFinished(force: true) }
    func becameActive() { refresh(); queueFinished() }
    func requestStart() { recordingRequested = true }
    func consumeStartRequest() { guard recordingRequested else { return }; recordingRequested = false; begin() }
    var lastSavedDescription: String {
        guard let item = pending.last else { return "" }
        guard item["playable"] as? Bool != false else { return "Файл не завершён" }
        return "\(max(0, item["durationMs"] as? Int ?? 0) / 1000) с, готово"
    }
    var hasUnfinishedFiles: Bool { pending.contains { $0["playable"] as? Bool == false } }

    var transferStatus: String? {
        // Only files accepted by queueFinished can be retried or assigned.
        let playable = pending.filter { $0["playable"] as? Bool != false }
        guard !playable.isEmpty else { return nil }
        if playable.contains(where: { $0["deliveryState"] as? String == "failed" }) {
            return "Не удалось передать на iPhone"
        }
        if playable.contains(where: { $0["deliveryState"] as? String != "delivered" }) {
            return "Ждём передачи на iPhone"
        }
        if playable.contains(where: { ($0["userId"] as? String ?? "").isEmpty }) {
            return "Выбери аккаунт на iPhone"
        }
        return "Ждём подтверждения iPhone"
    }

    private func queueFinished(force: Bool = false) {
        #if !targetEnvironment(simulator)
        guard let session, session.activationState == .activated else {
            if force { error = "Нет связи с iPhone. Повтори передачу позже." }
            return
        }
        let outstanding = Set(session.outstandingFileTransfers.compactMap { $0.file.metadata?["id"] as? String })
        for var item in store.pending() {
            guard let id = item["id"] as? String, item["playable"] as? Bool != false, !outstanding.contains(id) else { continue }
            let sent = item["sentAt"] as? Double ?? 0
            // A successful transport already placed the file on the phone.
            // Keep the Watch copy for the later note ACK, without retransmitting
            // the whole meeting every time the wearer raises their wrist.
            if !force && (item["deliveryState"] as? String == "delivered" || Date().timeIntervalSince1970 - sent < 60) { continue }
            item["sentAt"] = Date().timeIntervalSince1970
            item["deliveryState"] = "queued"; item.removeValue(forKey: "deliveryError")
            do { try store.persist(item); session.transferFile(store.fileURL(id), metadata: item) }
            catch { self.error = "Не удалось подготовить передачу. Оригинал остался на часах." }
        }
        refresh()
        #endif
    }
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        DispatchQueue.main.async {
            if error != nil {
                self.error = "Нет связи с iPhone. Повтори передачу позже."
                let waiting = self.connectivityWaiters; self.connectivityWaiters.removeAll()
                waiting.values.forEach { $0.resume() }
            }
            self.applyAccount(session.receivedApplicationContext)
            self.queueFinished()
            self.completeConnectivityIfReady()
        }
    }
    private func applyAccount(_ context: [String: Any]) {
        guard let userId = context["userId"] as? String, let origin = context["apiOrigin"] as? String else { return }
        store.configureAccount(userId, apiOrigin: origin, preservingRecording: true)
    }
    #if DEBUG
    /// Test dependency injection for an arriving account context while the real
    /// microphone stays active. This does not simulate a WCSession file transfer.
    func applyReviewAccountURL(_ url: URL) -> Bool {
        guard url.scheme == "doompile-watch", url.host == "review-account",
              ProcessInfo.processInfo.arguments.contains("--doompile-watch-review"),
              let key = ProcessInfo.processInfo.environment["DOOMPILE_WATCH_REVIEW_KEY"], UUID(uuidString: key) != nil,
              let owner = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "owner" })?.value,
              UUID(uuidString: owner) != nil else { return false }
        applyAccount(["userId": owner.lowercased(), "apiOrigin": "https://watch-review.invalid"])
        return true
    }
    #endif
    func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) { DispatchQueue.main.async { self.applyAccount(applicationContext); self.queueFinished(); self.completeConnectivityIfReady() } }
    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        DispatchQueue.main.async {
            defer { self.completeConnectivityIfReady() }
            guard let id = userInfo["id"] as? String else { return }
            if userInfo["type"] as? String == "recordingAcknowledged" {
                self.store.removeAcknowledgedWatchFile(id); self.refresh()
            } else if userInfo["type"] as? String == "recordingTransferFailed",
                      var item = self.store.metadata(id), item["deliveryState"] != nil {
                item["deliveryState"] = "failed"; item["deliveryError"] = true
                try? self.store.persist(item)
                self.error = "Открой Doompile на iPhone и повтори передачу. Оригинал остался на часах."
                self.refresh()
            }
        }
    }
    func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
        DispatchQueue.main.async {
            defer { self.completeConnectivityIfReady() }
            guard let id = fileTransfer.file.metadata?["id"] as? String, var item = self.store.metadata(id),
                  fileTransfer.file.metadata?["sentAt"] as? Double == item["sentAt"] as? Double else { return }
            if error != nil {
                item["deliveryState"] = "failed"
                self.error = "Не удалось передать запись. Она сохранена на часах."
            } else if item["deliveryError"] as? Bool != true {
                item["deliveryState"] = "delivered"
            }
            try? self.store.persist(item); self.refresh()
        }
    }
}
