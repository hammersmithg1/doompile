import AVFoundation
import Foundation

// Compiled only by the hosted iOS meeting preview on its disposable Mac.
// Use the app's URLSession transport and journal on a private copy of the
// Simulator audio. Never open the host app's standard recording directory.
@main
struct PreviewUpload {
    struct Input: Decodable {
        let directory: String
        let owner: String
        let port: Int
        let id: String
        let token: String?
    }

    static func finish(_ value: Any) -> Never {
        guard let data = try? JSONSerialization.data(withJSONObject: value) else { exit(2) }
        FileHandle.standardOutput.write(data)
        exit(0)
    }

    // Simulate file delivery and session activation on an isolated copy of
    // the Simulator's AAC. This does not claim a physical WCSession transfer.
    struct ReceiptFailure: Error {}
    static func verifyWatchIssues() throws {
        var issues = WatchRecordingIssues()
        let a: [String: Any] = ["id": UUID().uuidString, "deliveryState": "failed", "deliveryError": true]
        let b: [String: Any] = ["id": UUID().uuidString, "deliveryState": "failed"]
        var queued = a
        queued["deliveryState"] = "queued"
        queued.removeValue(forKey: "deliveryError")
        let refused = issues.message(for: [a])
        let failed = issues.message(for: [b])
        guard refused?.contains("Оригинал остался на часах") == true,
              failed?.contains("Не удалось передать запись") == true,
              issues.message(for: [a, b]) != nil,
              issues.message(for: [b]) == failed,
              issues.message(for: []) == nil,
              issues.message(for: [queued]) == nil,
              issues.message(for: [queued, b]) == failed else { throw ReceiptFailure() }
        issues.recording = "Микрофон недоступен"
        guard issues.message(for: [a]) == issues.recording,
              issues.message(for: []) == issues.recording else { throw ReceiptFailure() }
        issues.recording = nil
        guard issues.message(for: [], unreadable: true) != nil else { throw ReceiptFailure() }
    }

    static func verifyWatchReceipt(_ input: Input, source: URL, origin: String, duration: Double) throws {
        try verifyWatchIssues()
        let suite = "DoompilePreview.Watch." + UUID().uuidString
        let root = source.deletingLastPathComponent().appendingPathComponent(suite, isDirectory: true)
        guard let defaults = UserDefaults(suiteName: suite) else { exit(2) }
        var store = AudioRecordingStore(directory: root, defaults: defaults)
        store.configureAccount(input.owner, apiOrigin: origin)
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: root)
        }
        let id = input.id, target = store.fileURL(id)
        let bytes = try Data(contentsOf: source)
        let announced: [String: Any] = [
            "id": id, "source": "watch", "kind": "meeting", "status": "ready", "mimeType": "audio/mp4",
            "startedAt": AudioRecordingStore.timestamp(), "dailyDate": AudioRecordingStore.localDate(),
            "durationMs": Int(duration * 1000), "playable": true, "bytes": bytes.count,
            "imported": true, "uploaded": true // Incoming flags are never a local receipt.
        ]
        let ack = ["type": "recordingAcknowledged", "id": id]
        let refusal = ["type": "recordingTransferFailed", "id": id]
        var replies = AudioRecordingStore.WatchReplies()
        func deliver(_ file: URL, _ item: [String: Any]) throws {
            let copy = try store.stageWatchFile(file, moving: false)
            try store.receive(copy, metadata: item)
        }
        func failed(_ attempt: () throws -> Void) -> Bool {
            do { try attempt(); return false } catch { return true }
        }
        func rejected(_ file: URL, _ item: [String: Any]) -> Bool { failed { try deliver(file, item) } }
        let damaged = root.appendingPathComponent("invalid.m4a")
        try Data(bytes.prefix(32)).write(to: damaged)
        guard rejected(damaged, announced), store.metadata(id) == nil else { throw ReceiptFailure() }
        try Data(count: bytes.count).write(to: damaged)
        guard rejected(damaged, announced), store.metadata(id) == nil else { throw ReceiptFailure() }
        try deliver(source, announced)
        guard store.metadata(id)?["imported"] as? Bool == false,
              store.metadata(id)?["uploaded"] as? Bool == false,
              replies.drain(store, outstanding: []).isEmpty else { throw ReceiptFailure() }
        // A stray ACK for an unsent file must not delete its journal or audio.
        store.removeAcknowledgedWatchFile(id)
        guard store.metadata(id) != nil, try Data(contentsOf: target) == bytes else { throw ReceiptFailure() }
        let orphan = store.fileURL(UUID().uuidString)
        try bytes.write(to: orphan)
        guard store.readPending().unreadable else { throw ReceiptFailure() }
        try FileManager.default.removeItem(at: orphan)
        let corrupt = root.appendingPathComponent(UUID().uuidString + ".json")
        try Data([0]).write(to: corrupt)
        let partial = store.readPending()
        guard partial.unreadable, partial.records.count == 1, partial.records[0]["id"] as? String == id else { throw ReceiptFailure() }
        // A bad journal naming another local file must never overwrite that file's journal.
        var mismatch = announced
        mismatch["status"] = "recording"
        try JSONSerialization.data(withJSONObject: mismatch).write(to: corrupt)
        guard store.readPending().unreadable, store.metadata(id)?["status"] as? String == "ready" else { throw ReceiptFailure() }
        mismatch["id"] = corrupt.deletingPathExtension().lastPathComponent
        mismatch["status"] = "ready"
        mismatch["imported"] = false
        mismatch["userId"] = input.owner
        try JSONSerialization.data(withJSONObject: mismatch).write(to: corrupt)
        guard store.readPending().unreadable, store.readPending().records.count == 1 else { throw ReceiptFailure() }
        try FileManager.default.removeItem(at: corrupt)
        guard !store.readPending().unreadable else { throw ReceiptFailure() }
        _ = try store.claim(id, userId: input.owner, apiOrigin: origin)
        let blocker = root.appendingPathComponent("WatchReplies")
        try Data([0]).write(to: blocker)
        guard AudioRecordingStore(directory: blocker, defaults: defaults).readPending().unreadable else { throw ReceiptFailure() }
        guard failed({ try store.acknowledge(id) }), store.metadata(id)?["imported"] as? Bool == false else { throw ReceiptFailure() }
        replies.refuse(id, in: store)
        guard replies.drain(store, outstanding: []) == [refusal] else { throw ReceiptFailure() }
        replies.finished(refusal, succeeded: true, in: store)
        try FileManager.default.removeItem(at: blocker)
        try store.acknowledge(id)
        // Model termination after writing the marker but before the journal
        // commit. A marker alone can never acknowledge an unimported file.
        guard var uncommitted = store.metadata(id) else { throw ReceiptFailure() }
        uncommitted["imported"] = false
        try store.persist(uncommitted)
        replies = AudioRecordingStore.WatchReplies()
        guard replies.drain(store, outstanding: []).isEmpty else { throw ReceiptFailure() }
        try store.acknowledge(id)
        try store.markUploaded(id)
        guard store.pending().isEmpty, replies.drain(store, outstanding: nil).isEmpty else { throw ReceiptFailure() }
        // Relaunch during activation, followed by a failed WCSession transfer.
        store = AudioRecordingStore(directory: root, defaults: defaults)
        replies = AudioRecordingStore.WatchReplies()
        guard replies.drain(store, outstanding: [ack]).isEmpty,
              replies.drain(store, outstanding: []) == [ack],
              replies.drain(store, outstanding: []).isEmpty else { throw ReceiptFailure() }
        replies.activated()
        guard replies.drain(store, outstanding: [ack]).isEmpty else { throw ReceiptFailure() }
        let failedAt = Date()
        guard let delay = replies.finished(ack, succeeded: false, in: store, now: failedAt),
              delay == 60, replies.drain(store, outstanding: [], now: failedAt).isEmpty,
              replies.drain(store, outstanding: [], now: failedAt.addingTimeInterval(10)).isEmpty else {
            throw ReceiptFailure()
        }
        let retry = failedAt.addingTimeInterval(delay)
        guard replies.drain(store, outstanding: [], now: retry) == [ack],
              replies.drain(store, outstanding: [], now: retry).isEmpty,
              replies.finished(ack, succeeded: false, in: store, now: retry) == nil,
              replies.drain(store, outstanding: [], now: retry).isEmpty else { throw ReceiptFailure() }
        replies = AudioRecordingStore.WatchReplies()
        store.configureAccount(UUID().uuidString.lowercased(), apiOrigin: origin)
        guard replies.drain(store, outstanding: []).isEmpty else { throw ReceiptFailure() }
        store.configureAccount(input.owner, apiOrigin: "https://other.invalid")
        guard replies.drain(store, outstanding: []).isEmpty else { throw ReceiptFailure() }
        store.configureAccount(input.owner, apiOrigin: origin)
        guard replies.drain(store, outstanding: []) == [ack] else { throw ReceiptFailure() }
        replies.finished(ack, succeeded: true, in: store)
        replies = AudioRecordingStore.WatchReplies()
        guard replies.drain(store, outstanding: []).isEmpty else { throw ReceiptFailure() }

        try deliver(source, announced)
        try FileManager.default.removeItem(at: target)
        guard failed({ _ = try store.exportURL(id) }),
              replies.drain(store, outstanding: []) == [refusal] else { throw ReceiptFailure() }
        replies.finished(refusal, succeeded: true, in: store)
        // A playback GET must not replace the original journal with a
        // generic remote-cache entry or count as a new Watch receipt.
        let playback = root.appendingPathComponent("download.m4a")
        try Data(bytes.prefix(32)).write(to: playback)
        guard failed({ try store.cachePlayback(id, from: playback) }) else { throw ReceiptFailure() }
        try bytes.write(to: playback)
        try store.cachePlayback(id, from: playback)
        guard store.metadata(id)?["source"] as? String == "watch",
              store.metadata(id)?["userId"] as? String == input.owner,
              replies.drain(store, outstanding: []).isEmpty else { throw ReceiptFailure() }
        try FileManager.default.removeItem(at: target)
        try deliver(source, announced)
        guard try Data(contentsOf: target) == bytes else { throw ReceiptFailure() }
        // Same size and a decodable AAC are insufficient after a file swap.
        try bytes.write(to: target, options: .atomic)
        guard replies.drain(store, outstanding: []) == [refusal] else { throw ReceiptFailure() }
        replies.finished(refusal, succeeded: false, in: store)
        replies = AudioRecordingStore.WatchReplies()
        guard replies.drain(store, outstanding: []) == [refusal] else { throw ReceiptFailure() }
        replies.finished(refusal, succeeded: true, in: store)
        try deliver(source, announced)
        try Data(bytes.prefix(32)).write(to: target, options: .atomic)
        guard replies.drain(store, outstanding: []) == [refusal] else { throw ReceiptFailure() }
        try deliver(source, announced)
        // A delayed completion for the previous refusal cannot clear a new ACK.
        replies.finished(refusal, succeeded: true, in: store)
        guard replies.drain(store, outstanding: []) == [ack] else { throw ReceiptFailure() }
        replies.finished(ack, succeeded: true, in: store)
        try deliver(source, announced)
        var foreign = announced
        foreign["userId"] = UUID().uuidString.lowercased()
        foreign["apiOrigin"] = origin
        // Simulate the transport's refusal path as well as the storage error.
        func checkRefusal(_ file: URL, _ item: [String: Any]) throws {
            guard rejected(file, item) else { throw ReceiptFailure() }
            replies.refuse(id, in: store)
            guard replies.drain(store, outstanding: []) == [refusal] else { throw ReceiptFailure() }
            replies.finished(refusal, succeeded: true, in: store)
            guard replies.drain(store, outstanding: []).isEmpty else { throw ReceiptFailure() }
        }
        try checkRefusal(source, foreign)
        foreign["userId"] = input.owner
        foreign["apiOrigin"] = "https://other.invalid"
        try checkRefusal(source, foreign)
        try checkRefusal(damaged, announced)
        guard try Data(contentsOf: target) == bytes, store.pending().isEmpty,
              store.metadata(id)?["userId"] as? String == input.owner else { throw ReceiptFailure() }
        try deliver(source, announced)
        replies.verified(id)
        guard replies.drain(store, outstanding: []) == [ack] else { throw ReceiptFailure() }
        replies = AudioRecordingStore.WatchReplies()
        let journal = root.appendingPathComponent(id + ".json")
        let original = try Data(contentsOf: journal)
        try Data([0]).write(to: journal, options: .atomic)
        guard rejected(source, announced), store.readPending().unreadable,
              try Data(contentsOf: journal) == Data([0]), try Data(contentsOf: target) == bytes,
              replies.drain(store, outstanding: []) == [refusal] else { throw ReceiptFailure() }
        try original.write(to: journal, options: .atomic)
        replies.finished(refusal, succeeded: true, in: store)
        guard replies.drain(store, outstanding: []).isEmpty else { throw ReceiptFailure() }

        // Native stop can leave its initial journal behind when the final
        // write fails. A later scan should recover the same AAC without a reboot.
        guard var interrupted = store.metadata(id), try store.exportURL(id) == target else { throw ReceiptFailure() }
        interrupted["imported"] = false
        interrupted["uploaded"] = false
        interrupted["status"] = "recording"
        try store.persist(interrupted)
        let restored = store.readPending()
        guard !restored.unreadable, restored.records.count == 1,
              restored.records[0]["status"] as? String == "interrupted",
              restored.records[0]["playable"] as? Bool == true,
              try Data(contentsOf: target) == bytes, try Data(contentsOf: source) == bytes else { throw ReceiptFailure() }
        var delivered = restored.records[0]
        delivered["deliveryState"] = "delivered"
        try store.persist(delivered)
        store.removeAcknowledgedWatchFile(id)
        guard store.metadata(id) == nil, !FileManager.default.fileExists(atPath: target.path),
              try Data(contentsOf: source) == bytes else { throw ReceiptFailure() }
        // A late receipt removes the matching Watch journal even without a
        // manual retry. It must not clear a second transfer or a mic failure.
        var issues = WatchRecordingIssues()
        var other = delivered
        let second = UUID().uuidString
        other["id"] = second
        other["fileURI"] = store.fileURL(second).absoluteString
        other["deliveryState"] = "failed"
        delivered["deliveryState"] = "failed"
        delivered["deliveryError"] = true
        try bytes.write(to: target)
        try bytes.write(to: store.fileURL(second))
        try store.persist(delivered)
        try store.persist(other)
        guard store.pending().count == 2,
              issues.message(for: store.pending())?.contains("Оригинал остался на часах") == true else {
            throw ReceiptFailure()
        }
        issues.interrupted = id
        store.removeAcknowledgedWatchFile(id)
        guard store.pending().count == 1, store.pending().first?["id"] as? String == second,
              issues.message(for: store.pending())?.contains("Не удалось передать запись") == true,
              try Data(contentsOf: store.fileURL(second)) == bytes else { throw ReceiptFailure() }
        issues.recording = "Микрофон недоступен"
        store.removeAcknowledgedWatchFile(second)
        guard store.pending().isEmpty, issues.message(for: store.pending()) == issues.recording else {
            throw ReceiptFailure()
        }
        issues.recording = nil
        guard issues.message(for: store.pending()) == nil else { throw ReceiptFailure() }
    }

    static func main() throws {
        let env = ProcessInfo.processInfo.environment
        guard env["GITHUB_ACTIONS"] == "true", env["PREVIEW_PLATFORM"] == "ios",
              env["PREVIEW_SCENARIO"] == "meeting", let temporary = env["RUNNER_TEMP"] else { exit(2) }
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let folder = URL(fileURLWithPath: input.directory, isDirectory: true).resolvingSymlinksInPath()
        guard folder.deletingLastPathComponent().path == URL(fileURLWithPath: temporary).resolvingSymlinksInPath().path,
              folder.lastPathComponent.hasPrefix("preview-media-"), UUID(uuidString: input.id) != nil,
              UUID(uuidString: input.owner) != nil, (1024...65535).contains(input.port) else { exit(2) }
        let suite = "DoompilePreview." + UUID().uuidString
        guard let defaults = UserDefaults(suiteName: suite) else { exit(2) }
        let store = AudioRecordingStore(directory: folder, defaults: defaults)
        let origin = "http://127.0.0.1:\(input.port)"
        store.configureAccount(input.owner, apiOrigin: origin)
        defaults.removePersistentDomain(forName: suite)
        guard store.pending().contains(where: { $0["id"] as? String == input.id }),
              let audio = try? AVAudioPlayer(contentsOf: store.fileURL(input.id)), audio.duration > 0 else { exit(2) }
        // A separate invocation is allowed to mark the local copy only after
        // the JS controller's receipt checks and a second session's GET.
        guard let token = input.token else {
            if store.metadata(input.id)?["kind"] as? String == "meeting" {
                do { try verifyWatchReceipt(input, source: store.fileURL(input.id), origin: origin, duration: audio.duration) }
                catch { exit(3) }
            }
            try store.markUploaded(input.id)
            guard store.metadata(input.id)?["uploaded"] as? Bool == true,
                  !store.pending().contains(where: { $0["id"] as? String == input.id }) else { exit(2) }
            finish(["marked": true])
        }
        let headers = ["Authorization": "Bearer " + token, "X-Doompile-User-ID": input.owner]
        let url = URL(string: origin + "/api/v2/media/" + input.id)!
        store.upload(input.id, url: url, headers: headers) { result in
            switch result {
            case .success(let value): finish(value)
            case .failure(let issue): finish(["error": issue.code])
            }
        }
        withExtendedLifetime(store) { dispatchMain() }
    }
}
