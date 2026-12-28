import Foundation
import AVFoundation
#if !os(watchOS)
import CryptoKit
#endif
#if os(iOS)
import UIKit
#endif

/// The audio file and its small journal live in Application Support before any
/// network request. The same engine is used by the phone and the Watch app.
final class AudioRecordingStore: NSObject, AVAudioRecorderDelegate, AVAudioPlayerDelegate {
    static let shared = AudioRecordingStore()
    let directory: URL
    var onChange: (() -> Void)?
    private(set) var current: [String: Any]?
    private var recorder: AVAudioRecorder?
    private var preparing = false
    private var startGeneration = 0
    #if os(watchOS)
    private var player: AVAudioPlayer?
    #else
    private var player: AVPlayer?
    private var playbackItemEpoch = 0
    private var playbackItemObservation: NSKeyValueObservation?
    private var playbackPlayerObservation: NSKeyValueObservation?
    private var playbackDurationObservation: NSKeyValueObservation?
    private var playbackControlObservation: NSKeyValueObservation?
    private var playbackEndObservation: NSObjectProtocol?
    private var playbackFailureObservation: NSObjectProtocol?
    private var playbackTimeout: DispatchWorkItem?
    private var playbackDurationFallback = 0
    private var pendingPlayback: (generation: Int, account: [String: String], started: Bool, seeking: Bool,
                                  completion: (Result<[String: Any], Error>) -> Void)?
    #endif
    private var playbackID: String?
    private var playbackGeneration = 0
    private var playbackDownload: URLSessionDownloadTask?
    private(set) var account: [String: String] = [:]
    private let defaults: UserDefaults
    private let files = FileManager.default
    private lazy var network: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false; configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 60; configuration.timeoutIntervalForResource = 3600
        return URLSession(configuration: configuration, delegate: RecordingNetworkDelegate(), delegateQueue: nil)
    }()

    private override convenience init() {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        var folder = "DoompileRecordings"
        var persistenceDefaults = UserDefaults.standard
        #if DEBUG && os(watchOS)
        if ProcessInfo.processInfo.arguments.contains("--doompile-watch-review"),
           let key = ProcessInfo.processInfo.environment["DOOMPILE_WATCH_REVIEW_KEY"], UUID(uuidString: key) != nil {
            folder += "-Review-" + key
            persistenceDefaults = UserDefaults(suiteName: folder) ?? .standard
            if ProcessInfo.processInfo.arguments.contains("--doompile-watch-cleanup") {
                try? FileManager.default.removeItem(at: base.appendingPathComponent(folder, isDirectory: true))
                persistenceDefaults.removePersistentDomain(forName: folder)
            }
        }
        #endif
        self.init(directory: base.appendingPathComponent(folder, isDirectory: true), defaults: persistenceDefaults)
    }

    init(directory: URL, defaults: UserDefaults) {
        self.directory = directory
        self.defaults = defaults
        super.init()
        account = defaults.dictionary(forKey: "DoompileRecordingAccount") as? [String: String] ?? [:]
        try? files.createDirectory(at: directory, withIntermediateDirectories: true)
        #if os(iOS) || os(watchOS)
        NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(mediaServicesReset(_:)), name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
        #endif
    }

    static func validID(_ value: String) -> Bool {
        !value.isEmpty && value.count <= 100 && value.range(of: "^[a-zA-Z0-9_-]+$", options: .regularExpression) != nil
    }
    func fileURL(_ id: String) -> URL { directory.appendingPathComponent(id).appendingPathExtension("m4a") }
    private func journalURL(_ id: String) -> URL { directory.appendingPathComponent(id).appendingPathExtension("json") }
    func metadata(_ id: String) -> [String: Any]? {
        guard Self.validID(id), let data = try? Data(contentsOf: journalURL(id)),
              let item = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              item["id"] as? String == id else { return nil }
        return item
    }
    func persist(_ metadata: [String: Any]) throws {
        guard let id = metadata["id"] as? String, Self.validID(id) else { throw failure("Некорректный идентификатор записи") }
        let data = try JSONSerialization.data(withJSONObject: metadata, options: [.sortedKeys])
        try data.write(to: journalURL(id), options: .atomic)
        #if os(iOS) || os(watchOS)
        // Files remain writable when the screen locks after the first unlock.
        try files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: journalURL(id).path)
        #endif
    }
    private func failure(_ message: String) -> NSError { NSError(domain: "DoompileRecording", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
    private func notify() { onChange?() }
    var playback: [String: Any] {
        #if os(watchOS)
        return ["id": playbackID ?? "", "status": player?.isPlaying == true ? "playing" : player == nil ? "stopped" : "paused", "positionMs": Int((player?.currentTime ?? 0) * 1000), "durationMs": Int((player?.duration ?? 0) * 1000)]
        #else
        return ["id": playbackID ?? "", "status": player?.timeControlStatus == .playing ? "playing" : player == nil ? "stopped" : "paused",
                "positionMs": Self.playbackMilliseconds(player?.currentTime().seconds ?? 0),
                "durationMs": Self.playbackMilliseconds(player?.currentItem?.duration.seconds ?? .nan, fallback: playbackDurationFallback)]
        #endif
    }
    func state() -> [String: Any] {
        let value: Any = snapshot().map { $0 as Any } ?? NSNull()
        var result: [String: Any] = ["recording": value]
        if playbackID != nil { result["playback"] = playback }
        return result
    }
    func snapshot() -> [String: Any]? {
        guard var item = current else { return nil }
        item["durationMs"] = Int((recorder?.currentTime ?? 0) * 1000)
        item["paused"] = recorder?.isRecording == false
        if let id = item["id"] as? String { item["bytes"] = (try? files.attributesOfItem(atPath: fileURL(id).path)[.size]) ?? 0 }
        return item
    }
    // An unreadable journal must neither hide healthy siblings nor count as
    // an empty queue. Never use an embedded ID to open a different file.
    func readPending() -> (records: [[String: Any]], unreadable: Bool) {
        guard let urls = try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) else {
            return ([], true)
        }
        let journals = Set(urls.filter { $0.pathExtension == "json" }.map { $0.deletingPathExtension().lastPathComponent })
        var records = [[String: Any]]()
        var unreadable = urls.contains { url in
            let id = url.deletingPathExtension().lastPathComponent
            return url.pathExtension == "m4a" && UUID(uuidString: id) != nil && !journals.contains(id)
        }
        for id in journals {
            guard var item = metadata(id),
                  ["recording", "ready", "interrupted"].contains(item["status"] as? String ?? ""),
                  ["voice", "meeting"].contains(item["kind"] as? String ?? ""),
                  item["imported"] as? Bool == true || item["startedAt"] is String,
                  item["mimeType"] is String, validOwner(item) else {
                unreadable = true
                continue
            }
            if item["status"] as? String == "recording" {
                if current?["id"] as? String == id { continue }
                // A failed final journal write can leave a completed file
                // behind while the app stays open. Retry on the next scan.
                do { try recoverInterruptedFile(id, item: &item) }
                catch { unreadable = true; continue }
            }
            if item["imported"] as? Bool == true && item["uploaded"] as? Bool == true { continue }
            records.append(item)
        }
        records.sort { ($0["startedAt"] as? String ?? "") < ($1["startedAt"] as? String ?? "") }
        return (records, unreadable)
    }
    func pending() -> [[String: Any]] { readPending().records }
    private func validOwner(_ item: [String: Any]) -> Bool {
        if let owner = item["userId"] as? String, !owner.isEmpty, item["apiOrigin"] is String { return true }
        return item["source"] as? String == "watch" &&
            (item["userId"] == nil || item["userId"] as? String == "") &&
            (item["apiOrigin"] == nil || item["apiOrigin"] as? String == "")
    }
    private func isFinishedWatchMeeting(_ item: [String: Any]) -> Bool {
        guard item["source"] as? String == "watch", item["kind"] as? String == "meeting",
              item["mimeType"] as? String == "audio/mp4", item["playable"] as? Bool == true,
              ["ready", "interrupted"].contains(item["status"] as? String ?? ""),
              let started = item["startedAt"] as? String, Self.parseTimestamp(started) != nil,
              let duration = item["durationMs"] as? Int, duration >= 0 else { return false }
        return validOwner(item)
    }
    private func unused(_ id: String) -> Bool {
        !files.fileExists(atPath: journalURL(id).path) && !files.fileExists(atPath: fileURL(id).path)
    }
    func start(_ options: [String: Any], completion: @escaping (Result<[String: Any], Error>) -> Void) {
        guard current == nil, !preparing else { completion(.failure(failure("Запись уже идёт"))); return }
        guard let id = options["id"] as? String, Self.validID(id), unused(id) else { completion(.failure(failure("Некорректный или уже использованный идентификатор записи"))); return }
        pause()
        #if !os(watchOS)
        // Recording owns the audio session. A paused AVPlayer still retains an
        // output graph and KVO clients; release them before preparing the mic.
        clearPlayback()
        #endif
        startGeneration += 1
        let generation = startGeneration
        preparing = true
        let kind = options["kind"] as? String == "meeting" ? "meeting" : "voice"
        let ownerSnapshot = account
        let begin = {
            guard self.startGeneration == generation else { completion(.failure(self.failure("Запуск записи отменён"))); return }
            guard self.unused(id) else {
                self.preparing = false
                completion(.failure(self.failure("Этот номер записи уже занят")))
                return
            }
            do {
                self.pause()
                #if os(iOS) || os(watchOS)
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.record, mode: .default)
                #if os(iOS)
                // Capture gestures use taptic feedback after recording starts.
                try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
                #endif
                try session.setActive(true)
                #endif
                let settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16000.0, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32000, AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue]
                let recorder = try AVAudioRecorder(url: self.fileURL(id), settings: settings)
                recorder.delegate = self
                #if !os(watchOS)
                recorder.isMeteringEnabled = true
                #endif
                var item: [String: Any] = ["id": id, "kind": kind, "startedAt": Self.timestamp(), "dailyDate": options["dailyDate"] as? String ?? Self.localDate(), "durationMs": 0, "status": "recording", "source": "phone", "mimeType": "audio/mp4", "fileURI": self.fileURL(id).absoluteString, "bytes": 0, "imported": false, "playable": true]
                #if os(watchOS)
                item["source"] = "watch"
                #elseif os(macOS)
                item["source"] = "mac"
                #endif
                for key in ["userId", "apiOrigin", "noteId", "meetingId"] {
                    if let value = options[key] as? String { item[key] = value }
                    else if let value = ownerSnapshot[key] { item[key] = value }
                }
                item["uploaded"] = false
                guard recorder.prepareToRecord() else { throw self.failure("Не удалось подготовить микрофон") }
                try self.persist(item)
                #if os(iOS) || os(watchOS)
                try self.files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: self.fileURL(id).path)
                #endif
                guard recorder.record() else { throw self.failure("Не удалось начать запись") }
                self.recorder = recorder
                item["startedAt"] = Self.timestamp()
                self.current = item
                try self.persist(item)
                self.preparing = false
                self.notify()
                completion(.success(item))
            } catch {
                self.preparing = false
                self.recorder?.delegate = nil; self.recorder?.stop(); self.recorder = nil; self.current = nil
                try? self.files.removeItem(at: self.fileURL(id))
                try? self.files.removeItem(at: self.journalURL(id))
                self.deactivate()
                completion(.failure(error))
            }
        }
        #if os(macOS)
        AVCaptureDevice.requestAccess(for: .audio) { granted in DispatchQueue.main.async { if self.startGeneration != generation { completion(.failure(self.failure("Запуск записи отменён"))) } else if granted { begin() } else { self.preparing = false; completion(.failure(self.failure("Разрешите доступ к микрофону в настройках системы"))) } } }
        #else
        AVAudioSession.sharedInstance().requestRecordPermission { granted in DispatchQueue.main.async { if self.startGeneration != generation { completion(.failure(self.failure("Запуск записи отменён"))) } else if granted { begin() } else { self.preparing = false; completion(.failure(self.failure("Разрешите доступ к микрофону в настройках системы"))) } } }
        #endif
    }
    static func timestamp() -> String {
        let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: Date())
    }
    static func parseTimestamp(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
    static func localDate() -> String {
        let formatter = DateFormatter(); formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.dateFormat = "yyyy-MM-dd"; return formatter.string(from: Date())
    }
    func setPaused(_ id: String, paused: Bool) throws {
        guard current?["id"] as? String == id, let recorder else { throw failure("Запись не идёт") }
        if paused && recorder.isRecording {
            recorder.pause()
        } else if !paused && !recorder.isRecording {
            guard recorder.record() else { throw failure("Не удалось продолжить запись. Сохрани записанную часть.") }
        }
        notify()
    }
    func level(_ id: String) -> Double {
        guard current?["id"] as? String == id, let recorder, recorder.isRecording else { return 0 }
        recorder.updateMeters()
        return min(1, max(0, 1 + Double(recorder.averagePower(forChannel: 0)) / 55))
    }
    func setMode(_ kind: String) throws -> [String: Any] {
        guard var item = current else { throw failure("Запись не идёт") }
        item["kind"] = kind == "meeting" ? "meeting" : "voice"
        try persist(item); current = item; notify(); return snapshot() ?? item
    }
    @discardableResult func stop(interruption: String? = nil) throws -> [String: Any] {
        guard var item = snapshot(), let id = item["id"] as? String else { throw failure("Запись не идёт") }
        defer { deactivate(); notify() }
        let active = recorder
        recorder = nil; current = nil
        active?.delegate = nil; active?.stop()
        item.removeValue(forKey: "paused")
        item["status"] = interruption == nil ? "ready" : "interrupted"
        item["bytes"] = (try? files.attributesOfItem(atPath: fileURL(id).path)[.size]) ?? 0
        if let duration = recordingDuration(fileURL(id)) {
            item["playable"] = true
            item["durationMs"] = max(item["durationMs"] as? Int ?? 0, duration)
        } else { item["playable"] = false }
        if let interruption { item["error"] = interruption }
        if item["playable"] as? Bool == false {
            item["error"] = item["bytes"] as? Int == 0 ? "В записи нет аудиоданных." : "Не удалось завершить аудиофайл."
        }
        do { try persist(item) }
        catch { throw failure("Запись остановлена. Не удалось сохранить сведения о файле. Проверь свободное место.") }
        return item
    }
    func cancel() throws {
        startGeneration += 1; preparing = false
        guard let id = current?["id"] as? String else { return }
        recorder?.delegate = nil; recorder?.stop(); recorder = nil; current = nil
        if files.fileExists(atPath: fileURL(id).path) { try files.removeItem(at: fileURL(id)) }
        try files.removeItem(at: journalURL(id))
        deactivate(); notify()
    }
    func discard(_ id: String) throws {
        guard Self.validID(id), current?["id"] as? String != id else { throw failure("Нельзя удалить активную запись") }
        guard let item = metadata(id) else {
            guard !files.fileExists(atPath: fileURL(id).path) else { throw failure("Не удалось определить владельца файла") }
            return // An already cancelled/discarded file is a successful no-op.
        }
        guard ownedByCurrentAccount(id), item["imported"] as? Bool != true else { throw failure("Нельзя удалить добавленную запись или файл другого аккаунта") }
        if files.fileExists(atPath: fileURL(id).path) { try files.removeItem(at: fileURL(id)) }
        try files.removeItem(at: journalURL(id)); notify()
    }
    func acknowledge(_ id: String) throws {
        guard ownedByCurrentAccount(id), var item = metadata(id), item["status"] as? String != "recording" else { throw failure("Запись не найдена или ещё идёт") }
        #if !os(watchOS)
        // Write the intent first. A crash here leaves imported=false, so
        // recovery must finish the document before an ACK can be sent.
        if item["source"] as? String == "watch" { try requestWatchReply(id, item: item) }
        #endif
        item["imported"] = true; try persist(item); notify()
    }
    func markUploaded(_ id: String) throws {
        guard ownedByCurrentAccount(id), var item = metadata(id), item["status"] as? String != "recording" else { throw failure("Запись не найдена или ещё идёт") }
        item["uploaded"] = true; try persist(item); notify()
    }
    func configureAccount(_ userId: String, apiOrigin: String, preservingRecording: Bool = false) {
        let next = userId.isEmpty ? [:] : ["userId": userId, "apiOrigin": apiOrigin]
        if next != account {
            invalidatePlaybackDownload()
            if !preservingRecording {
                startGeneration += 1; preparing = false
                if current != nil { try? stop(interruption: "Запись завершена при смене аккаунта. Сохранена записанная часть.") }
            }
            clearPlayback()
            if current == nil && !preparing { deactivate() }
        }
        account = next
        defaults.set(account, forKey: "DoompileRecordingAccount")
    }
    func claim(_ id: String, userId: String, apiOrigin: String) throws -> [String: Any] {
        guard var item = metadata(id), item["source"] as? String == "watch",
              item["userId"] == nil || item["userId"] as? String == "",
              item["apiOrigin"] == nil || item["apiOrigin"] as? String == "",
              !userId.isEmpty, account["userId"] == userId, account["apiOrigin"] == apiOrigin
        else { throw failure("Выбери исходный аккаунт для записи с часов.") }
        item["userId"] = userId; item["apiOrigin"] = apiOrigin
        try persist(item); notify(); return item
    }
    #if !os(watchOS)
    private func watchFileIsReadable(_ url: URL, bytes: Int) -> Bool {
        guard bytes > 0, bytes <= 512 * 1024 * 1024,
              let info = try? url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]),
              info.isRegularFile == true, info.fileSize == bytes else { return false }
        return recordingDuration(url) != nil
    }

    // Only undelivered responses get a marker. Its fingerprint binds the
    // recording and account without duplicating their metadata or credentials.
    private var replyDirectory: URL { directory.appendingPathComponent("WatchReplies", isDirectory: true) }
    private func replyURL(_ id: String) -> URL { replyDirectory.appendingPathComponent(id) }
    private func writeReply(_ id: String, data: Data) throws {
        guard UUID(uuidString: id) != nil else { throw failure("Некорректный номер записи с часов") }
        try files.createDirectory(at: replyDirectory, withIntermediateDirectories: true)
        #if os(iOS)
        try data.write(to: replyURL(id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: replyURL(id), options: .atomic)
        #endif
    }
    private func watchIdentity(_ item: [String: Any]) -> Data? {
        guard let id = item["id"] as? String, UUID(uuidString: id) != nil,
              isFinishedWatchMeeting(item),
              let owner = item["userId"] as? String, !owner.isEmpty,
              let origin = item["apiOrigin"] as? String, !origin.isEmpty,
              let started = item["startedAt"] as? String,
              let bytes = item["bytes"] as? Int,
              let info = try? files.attributesOfItem(atPath: fileURL(id).path),
              let inode = info[.systemFileNumber] as? NSNumber,
              let data = try? JSONSerialization.data(withJSONObject: [id, owner, origin, started, String(bytes), inode.stringValue])
        else { return nil }
        return Data(SHA256.hash(data: data))
    }
    private func requestWatchReply(_ id: String, item: [String: Any]) throws {
        guard let data = watchIdentity(item), let bytes = item["bytes"] as? Int,
              watchFileIsReadable(fileURL(id), bytes: bytes) else {
            throw failure("Не удалось проверить аудио. Повтори передачу с часов.")
        }
        try writeReply(id, data: data)
    }

    struct WatchReplies {
        private static let refused = Data([0])
        private var volatileRefusals = Set<String>()
        private var inFlight = Set<String>()
        private var retryAfter = [String: Date]()
        mutating func activated() { inFlight.removeAll() }
        mutating func verified(_ id: String) {
            volatileRefusals.remove(id)
            retryAfter[id] = nil
        }
        mutating func refuse(_ id: String, in store: AudioRecordingStore) {
            guard UUID(uuidString: id) != nil else { return }
            do { try store.writeReply(id, data: Self.refused) }
            catch {
                // If even a refusal cannot be written, invalidate a stale
                // positive marker and retain the refusal in memory.
                if let ticket = try? Data(contentsOf: store.replyURL(id)), ticket != Self.refused {
                    try? store.files.removeItem(at: store.replyURL(id))
                }
                volatileRefusals.insert(id)
            }
        }
        mutating func drain(_ store: AudioRecordingStore, outstanding: [[String: Any]]?,
                            now: Date = Date()) -> [[String: String]] {
            guard let outstanding else { return [] }
            let busy = Set(outstanding.compactMap { $0["id"] as? String })
            let saved = (try? store.files.contentsOfDirectory(atPath: store.replyDirectory.path)) ?? []
            let waiting = volatileRefusals.union(saved).subtracting(busy).subtracting(inFlight)
            let batch = waiting.compactMap { id -> [String: String]? in
                guard UUID(uuidString: id) != nil, (retryAfter[id] ?? .distantPast) <= now else { return nil }
                let refusal = ["type": "recordingTransferFailed", "id": id]
                if volatileRefusals.contains(id) { return refusal }
                guard let ticket = try? Data(contentsOf: store.replyURL(id)) else { return nil }
                if ticket == Self.refused { return refusal }
                guard let item = store.metadata(id) else { refuse(id, in: store); return refusal }
                guard store.ownedByCurrentAccount(id) else { return nil }
                guard store.watchIdentity(item) == ticket,
                      let bytes = item["bytes"] as? Int, store.watchFileIsReadable(store.fileURL(id), bytes: bytes) else {
                    refuse(id, in: store)
                    return refusal
                }
                guard item["imported"] as? Bool == true else { return nil }
                return ["type": "recordingAcknowledged", "id": id]
            }
            inFlight.formUnion(batch.compactMap { $0["id"] })
            return batch
        }
        // transferUserInfo only queues work. Keep the marker until WCSession
        // reports success, including across relaunches and account changes.
        @discardableResult
        mutating func finished(_ reply: [String: Any], succeeded: Bool, in store: AudioRecordingStore,
                               now: Date = Date()) -> TimeInterval? {
            guard let id = reply["id"] as? String, UUID(uuidString: id) != nil,
                  let type = reply["type"] as? String,
                  ["recordingAcknowledged", "recordingTransferFailed"].contains(type) else { return nil }
            inFlight.remove(id)
            guard succeeded else {
                // A reconnect during the cooldown may be the last event this
                // process sees. Wake once per failed transfer, never in a loop.
                let delay: TimeInterval = 60
                let previous = retryAfter.updateValue(now.addingTimeInterval(delay), forKey: id)
                return previous == nil ? delay : nil
            }
            retryAfter[id] = nil
            let failed = type == "recordingTransferFailed"
            if failed { volatileRefusals.remove(id) }
            guard let ticket = try? Data(contentsOf: store.replyURL(id)),
                  (ticket == Self.refused) == failed else { return nil }
            do { try store.files.removeItem(at: store.replyURL(id)) }
            catch { retryAfter[id] = now.addingTimeInterval(60) }
            return nil
        }
    }

    struct WatchFile { fileprivate let url: URL }
    func stageWatchFile(_ source: URL, moving: Bool) throws -> WatchFile {
        let staging = directory.appendingPathComponent(".incoming-" + UUID().uuidString).appendingPathExtension("m4a")
        if moving { try files.moveItem(at: source, to: staging) }
        else { try files.copyItem(at: source, to: staging) }
        return WatchFile(url: staging)
    }

    // Validate and compare large files on the delivery queue. Only the final
    // identity check, atomic moves and journal update need the main queue.
    func receive(_ file: WatchFile, metadata original: [String: Any]) throws {
        let staging = file.url
        defer { try? files.removeItem(at: staging) }
        let invalid = failure("Некорректная запись с часов")
        let owner = original["userId"] as? String ?? "", origin = original["apiOrigin"] as? String ?? ""
        guard let id = original["id"] as? String, UUID(uuidString: id) != nil,
              isFinishedWatchMeeting(original), owner.isEmpty == origin.isEmpty,
              let size = original["bytes"] as? Int, watchFileIsReadable(staging, bytes: size) else { throw invalid }
        #if os(iOS)
        try files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: staging.path)
        #endif
        let target = fileURL(id)
        let info = try? files.attributesOfItem(atPath: target.path)
        let matches = info?[.size] as? Int == size && files.contentsEqual(atPath: target.path, andPath: staging.path)
        let install = {
            try self.installWatchFile(staging, id: id, metadata: original, owner: owner, origin: origin,
                                      matchingFile: matches ? info?[.systemFileNumber] as? NSNumber : nil)
        }
        if Thread.isMainThread { try install() } else { try DispatchQueue.main.sync(execute: install) }
    }
    private func installWatchFile(_ staging: URL, id: String, metadata original: [String: Any],
                                  owner: String, origin: String, matchingFile: NSNumber?) throws {
        let invalid = failure("Не удалось сверить запись с часов")
        let target = fileURL(id)
        let existing = metadata(id)
        if let existing {
            // A claim on iPhone survives a replay of an initially unassigned recording.
            guard isFinishedWatchMeeting(existing),
                  existing["startedAt"] as? String == original["startedAt"] as? String,
                  existing["durationMs"] as? Int == original["durationMs"] as? Int,
                  existing["dailyDate"] as? String == original["dailyDate"] as? String,
                  let size = original["bytes"] as? Int, existing["bytes"] as? Int == size,
                  owner.isEmpty || (existing["userId"] as? String == owner &&
                                    existing["apiOrigin"] as? String == origin) else { throw invalid }
            if watchFileIsReadable(target, bytes: size) {
                guard let matchingFile,
                      try files.attributesOfItem(atPath: target.path)[.systemFileNumber] as? NSNumber == matchingFile
                else { throw invalid }
                if existing["imported"] as? Bool == true { try requestWatchReply(id, item: existing) }
                return
            }
        } else if files.fileExists(atPath: journalURL(id).path) {
            throw invalid // Never replace an unreadable journal of unknown ownership.
        }
        // Preserve the existing partial or orphan under a separate name.
        var recovered: URL?
        if files.fileExists(atPath: target.path) {
            let backup = directory.appendingPathComponent(".recovered-" + UUID().uuidString).appendingPathExtension("m4a")
            try files.moveItem(at: target, to: backup); recovered = backup
        }
        do {
            try files.moveItem(at: staging, to: target)
            if existing == nil {
                // Only the Watch recording fields belong in a fresh journal.
                // The phone chooses its own local path, import and upload state.
                let keys: Set<String> = ["id", "kind", "status", "source", "mimeType", "startedAt", "dailyDate",
                                         "durationMs", "playable", "bytes", "userId", "apiOrigin",
                                         "sentAt", "deliveryState", "deliveryError", "error"]
                var item = original.filter { keys.contains($0.key) }
                item["fileURI"] = target.absoluteString
                item["imported"] = false
                item["uploaded"] = false
                try persist(item)
            }
        } catch {
            if existing == nil { try? files.removeItem(at: journalURL(id)) }
            try? files.removeItem(at: target)
            if let recovered { try? files.moveItem(at: recovered, to: target) }
            throw error
        }
        if let existing, existing["imported"] as? Bool == true { try requestWatchReply(id, item: existing) }
        notify()
    }
    #endif
    func removeAcknowledgedWatchFile(_ id: String) {
        guard current?["id"] as? String != id, let item = metadata(id),
              isFinishedWatchMeeting(item),
              ["queued", "delivered", "failed"].contains(item["deliveryState"] as? String ?? "") else { return }
        if files.fileExists(atPath: fileURL(id).path) {
            do { try files.removeItem(at: fileURL(id)) } catch { return }
        }
        try? files.removeItem(at: journalURL(id)); notify()
    }
    private func recordingDuration(_ url: URL) -> Int? {
        guard let audio = try? AVAudioPlayer(contentsOf: url), audio.duration.isFinite,
              audio.duration > 0, audio.duration < Double(Int.max / 1000) else { return nil }
        return Int(audio.duration * 1000)
    }
    private func recoverInterruptedFile(_ id: String, item: inout [String: Any]) throws {
        let url = fileURL(id)
        let info = try files.attributesOfItem(atPath: url.path)
        item["status"] = "interrupted"
        item["bytes"] = info[.size] ?? 0
        if let duration = recordingDuration(url) {
            item["error"] = "Запись прервана. Сохранена доступная часть."
            item["durationMs"] = duration
            item["playable"] = true
        } else {
            item["error"] = "Запись была прервана до завершения файла. Файл сохранён на устройстве, но может не воспроизводиться."
            item["playable"] = false
        }
        try persist(item)
    }
    private func ownedByCurrentAccount(_ id: String) -> Bool {
        guard let item = metadata(id) else { return Self.validID(id) && unused(id) }
        return !(account["userId"] ?? "").isEmpty && item["userId"] as? String == account["userId"] && item["apiOrigin"] as? String == account["apiOrigin"]
    }
    #if DEBUG
    func resetReviewRecordings(_ ownerID: String) throws {
        let environment = ProcessInfo.processInfo.environment, arguments = ProcessInfo.processInfo.arguments
        guard UUID(uuidString: ownerID) != nil,
              environment["DOOMPILE_UI_TESTING"] == "1",
              environment["DOOMPILE_REVIEW_STORAGE_KEY"]?.lowercased().hasSuffix(":" + ownerID.lowercased()) == true,
              arguments.contains("--doompile-review"), arguments.contains("--doompile-reset") else { throw failure("Очистка доступна только отдельному UI preview") }
        if current?["userId"] as? String == ownerID { try cancel() }
        if account["userId"] == ownerID { pause() }
        for url in (try files.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) where url.pathExtension == "json" {
            guard let item = metadata(url.deletingPathExtension().lastPathComponent), item["userId"] as? String == ownerID, let id = item["id"] as? String, Self.validID(id) else { continue }
            if files.fileExists(atPath: fileURL(id).path) { try files.removeItem(at: fileURL(id)) }
            try files.removeItem(at: url)
        }
        notify()
    }
    #endif
    func exportURL(_ id: String) throws -> URL {
        let url = fileURL(id)
        guard Self.validID(id), ownedByCurrentAccount(id), current?["id"] as? String != id,
              metadata(id) != nil, files.isReadableFile(atPath: url.path),
              let info = try? url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]),
              info.isRegularFile == true, (info.fileSize ?? 0) > 0 else { throw failure("Файл записи недоступен") }
        return url
    }
    private func invalidatePlaybackDownload() {
        playbackGeneration += 1; playbackDownload?.cancel(); playbackDownload = nil
        #if !os(watchOS)
        // A pending AVPlayer may already be waiting to start. Cancel that
        // automatic start as well as its download/readiness completion.
        if pendingPlayback != nil { player?.pause() }
        finishPendingPlayback()
        #endif
    }
    func cachePlayback(_ id: String, from staging: URL) throws {
        let local = fileURL(id)
        // A Watch delivery or recovery may have completed during the GET.
        // Never replace its account, import state or receipt with a cache hit.
        guard Self.validID(id), ownedByCurrentAccount(id) else { throw failure("Аудио недоступно для этого аккаунта") }
        if files.fileExists(atPath: local.path) { return }
        guard let size = try files.attributesOfItem(atPath: staging.path)[.size] as? Int, size > 0 else {
            throw failure("В записи нет аудиоданных.")
        }
        if let original = metadata(id) {
            guard original["bytes"] as? Int == size else { throw failure("Размер файла не совпадает с исходным.") }
            try files.moveItem(at: staging, to: local)
            return
        }
        try files.moveItem(at: staging, to: local)
        let item: [String: Any] = [
            "id": id, "kind": "voice", "source": "remote", "status": "ready", "startedAt": Self.timestamp(),
            "dailyDate": Self.localDate(), "durationMs": 0, "mimeType": "audio/mp4", "fileURI": local.absoluteString,
            "bytes": size, "imported": true, "uploaded": true, "playable": true,
            "userId": account["userId"] ?? "", "apiOrigin": account["apiOrigin"] ?? ""
        ]
        do { try persist(item) }
        catch { try? files.removeItem(at: local); throw error }
    }
    func play(_ id: String, remote: URL?, headers: [String: String], completion: @escaping (Result<[String: Any], Error>) -> Void) {
        guard current == nil, !preparing else { completion(.failure(failure("Сначала завершите запись"))); return }
        guard Self.validID(id), ownedByCurrentAccount(id) else { completion(.failure(failure("Аудио принадлежит другому аккаунту или не выбрано для импорта"))); return }
        invalidatePlaybackDownload()
        let local = fileURL(id)
        if files.fileExists(atPath: local.path) { beginPlayback(id, url: local, completion: completion); return }
        guard let remote, Self.allowedURL(remote) else { completion(.failure(failure("Аудио недоступно на этом устройстве"))); return }
        let playbackAccount = account, generation = playbackGeneration
        var request = URLRequest(url: remote)
        headers.forEach { request.setValue($0.value, forHTTPHeaderField: $0.key) }
        let task = network.downloadTask(with: request) { temporary, response, error in
            guard error == nil, let temporary, let response = response as? HTTPURLResponse, response.statusCode == 200 else {
                DispatchQueue.main.async {
                    guard self.playbackGeneration == generation, self.account == playbackAccount, self.current == nil, !self.preparing else { completion(.success(self.playback)); return }
                    self.playbackDownload = nil
                    completion(.failure(error ?? self.failure("Не удалось загрузить аудио")))
                }
                return
            }
            // URLSession removes its temporary file when this callback returns.
            // Move it before hopping to main, where recording/account state lives.
            let staging = self.directory.appendingPathComponent("download-" + UUID().uuidString).appendingPathExtension("m4a")
            do { try self.files.moveItem(at: temporary, to: staging) }
            catch {
                DispatchQueue.main.async {
                    guard self.playbackGeneration == generation, self.account == playbackAccount, self.current == nil, !self.preparing else { completion(.success(self.playback)); return }
                    completion(.failure(error))
                }
                return
            }
            DispatchQueue.main.async {
                defer { try? self.files.removeItem(at: staging) }
                guard self.playbackGeneration == generation, self.account == playbackAccount, self.current == nil, !self.preparing else { completion(.success(self.playback)); return }
                self.playbackDownload = nil
                do {
                    try self.cachePlayback(id, from: staging)
                    self.beginPlayback(id, url: local, completion: completion)
                } catch { completion(.failure(error)) }
            }
        }
        playbackDownload = task; task.resume()
    }
    private func beginPlayback(_ id: String, url: URL, completion: @escaping (Result<[String: Any], Error>) -> Void) {
        guard current == nil, !preparing else { completion(.success(playback)); return }
        #if os(watchOS)
        // Watch recordings are native AAC; AVPlayer is unavailable on watchOS.
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback)
            try AVAudioSession.sharedInstance().setActive(true)
            if playbackID == id, let player {
                guard player.play() else { throw failure("Не удалось продолжить воспроизведение") }
            } else {
                clearPlayback()
                let value = try AVAudioPlayer(contentsOf: url); value.delegate = self
                guard value.prepareToPlay(), value.play() else { throw failure("Не удалось воспроизвести аудио") }
                player = value; playbackID = id
            }
            notify(); completion(.success(playback))
        } catch { completion(.failure(error)) }
        #else
        if playbackID != id || player?.status == .failed || player?.currentItem?.status == .failed || player?.currentItem == nil {
            clearPlayback()
            let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
            let item = AVPlayerItem(asset: asset)
            let value = AVPlayer(playerItem: item)
            value.automaticallyWaitsToMinimizeStalling = false
            player = value; playbackID = id
            observePlayback(value, item: item, epoch: playbackItemEpoch)
        }
        playbackDurationFallback = (metadata(id)?["durationMs"] as? NSNumber)?.intValue ?? 0
        pendingPlayback = (playbackGeneration, account, false, false, completion)
        let generation = playbackGeneration, epoch = playbackItemEpoch
        let timeout = DispatchWorkItem { [weak self] in
            guard let self, self.pendingPlayback?.generation == generation else { return }
            if self.player?.timeControlStatus == .playing { self.finishPendingPlayback() }
            else { self.failPlayback(self.failure("Не удалось подготовить аудиозапись к воспроизведению"), epoch: epoch) }
        }
        playbackTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: timeout)
        if let value = player, let item = value.currentItem,
           item.duration.seconds.isFinite, item.duration.seconds > 0,
           value.currentTime().seconds >= item.duration.seconds - 0.01 {
            pendingPlayback?.seeking = true
            value.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self, weak value] finished in
                DispatchQueue.main.async {
                    guard let self, self.playbackItemEpoch == epoch, self.player === value,
                          self.pendingPlayback?.generation == generation else { return }
                    self.pendingPlayback?.seeking = false
                    if finished { self.startPreparedPlayback() }
                    else { self.failPlayback(self.failure("Не удалось начать запись сначала"), epoch: epoch) }
                }
            }
        } else { startPreparedPlayback() }
        #endif
    }
    private func clearPlayback() {
        #if os(watchOS)
        player?.stop(); player = nil; playbackID = nil
        #else
        playbackItemEpoch += 1
        playbackItemObservation?.invalidate(); playbackItemObservation = nil
        playbackPlayerObservation?.invalidate(); playbackPlayerObservation = nil
        playbackDurationObservation?.invalidate(); playbackDurationObservation = nil
        playbackControlObservation?.invalidate(); playbackControlObservation = nil
        if let token = playbackEndObservation { NotificationCenter.default.removeObserver(token) }
        if let token = playbackFailureObservation { NotificationCenter.default.removeObserver(token) }
        playbackEndObservation = nil; playbackFailureObservation = nil
        player?.pause(); player?.replaceCurrentItem(with: nil); player = nil
        playbackID = nil; playbackDurationFallback = 0
        #endif
    }
    #if !os(watchOS)
    private static func playbackMilliseconds(_ seconds: Double, fallback: Int = 0) -> Int {
        guard seconds.isFinite, seconds >= 0, seconds < Double(Int.max / 1000) else { return max(0, fallback) }
        return Int(seconds * 1000)
    }
    private func finishPendingPlayback(error: Error? = nil) {
        let pending = pendingPlayback
        pendingPlayback = nil
        playbackTimeout?.cancel(); playbackTimeout = nil
        guard let pending else { return }
        if let error, pending.generation == playbackGeneration, pending.account == account, current == nil, !preparing {
            pending.completion(.failure(error))
        } else { pending.completion(.success(playback)) }
    }
    private func failPlayback(_ error: Error, epoch: Int) {
        guard playbackItemEpoch == epoch else { return }
        clearPlayback()
        finishPendingPlayback(error: error)
        deactivate(); notify()
    }
    private func startPreparedPlayback() {
        guard let pending = pendingPlayback, !pending.started, !pending.seeking else { return }
        guard pending.generation == playbackGeneration, pending.account == account, current == nil, !preparing else {
            player?.pause(); finishPendingPlayback(); return
        }
        guard let player, let item = player.currentItem else { return }
        guard item.status == .readyToPlay else { return }
        // Duration can finish loading just after readiness. Its KVO callback
        // retries this path; the existing one-shot timeout bounds invalid files.
        guard item.duration.seconds.isFinite, item.duration.seconds > 0 else { return }
        do {
            // This is the final fence before mutating the recording session.
            // No download/KVO/seek callback may switch it during a capture.
            pendingPlayback?.started = true
            #if os(iOS)
            try AVAudioSession.sharedInstance().setCategory(.playback)
            try AVAudioSession.sharedInstance().setActive(true)
            #endif
            player.playImmediately(atRate: 1)
            if player.timeControlStatus == .playing { finishPendingPlayback() }
            notify()
        } catch { failPlayback(error, epoch: playbackItemEpoch) }
    }
    private func observePlayback(_ value: AVPlayer, item: AVPlayerItem, epoch: Int) {
        // Initial KVO callbacks are deferred until all tokens/pending state are
        // installed. Item identity survives pause/resume; request tokens do not.
        playbackItemObservation = item.observe(\.status, options: [.initial, .new]) { [weak self, weak item] _, _ in
            DispatchQueue.main.async {
                guard let self, let item, self.playbackItemEpoch == epoch, self.player?.currentItem === item else { return }
                if item.status == .failed { self.failPlayback(item.error ?? self.failure("Не удалось воспроизвести аудио"), epoch: epoch) }
                else { self.startPreparedPlayback() }
            }
        }
        playbackPlayerObservation = value.observe(\.status, options: [.initial, .new]) { [weak self, weak value] _, _ in
            DispatchQueue.main.async {
                guard let self, let value, self.playbackItemEpoch == epoch, self.player === value else { return }
                if value.status == .failed { self.failPlayback(value.error ?? self.failure("Не удалось воспроизвести аудио"), epoch: epoch) }
            }
        }
        playbackDurationObservation = item.observe(\.duration, options: [.new]) { [weak self, weak item] _, _ in
            DispatchQueue.main.async {
                guard let self, let item, self.playbackItemEpoch == epoch, self.player?.currentItem === item else { return }
                self.startPreparedPlayback()
            }
        }
        playbackControlObservation = value.observe(\.timeControlStatus, options: [.initial, .new]) { [weak self, weak value] _, _ in
            DispatchQueue.main.async {
                guard let self, let value, self.playbackItemEpoch == epoch, self.player === value else { return }
                guard self.current == nil, !self.preparing else {
                    // Never feed an unchanged paused value back into its own
                    // observer or flood the bridge while capture owns audio.
                    if value.timeControlStatus != .paused { value.pause() }
                    return
                }
                if value.timeControlStatus == .playing { self.finishPendingPlayback() }
                self.notify()
            }
        }
        playbackEndObservation = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self, weak item] _ in
            // This observer already runs on main. An extra hop could let a new
            // same-item play/seek begin before this prior cycle's end clears it.
            guard let self, let item, self.playbackItemEpoch == epoch, self.player?.currentItem === item,
                  self.pendingPlayback?.seeking != true else { return }
            let duration = item.duration.seconds, position = self.player?.currentTime().seconds ?? .nan
            guard duration.isFinite, duration > 0, position.isFinite, position >= duration - 0.01 else { return }
            self.clearPlayback(); self.finishPendingPlayback(); self.deactivate(); self.notify()
        }
        playbackFailureObservation = NotificationCenter.default.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main) { [weak self, weak item] _ in
            DispatchQueue.main.async {
                guard let self, let item, self.playbackItemEpoch == epoch, self.player?.currentItem === item else { return }
                self.failPlayback(item.error ?? self.failure("Воспроизведение аудио прервано"), epoch: epoch)
            }
        }
    }
    // A seek belongs to the already prepared player. It must not start
    // playback, unpause, or apply to a new recording after an account switch.
    func seek(_ id: String, milliseconds: Double, completion: @escaping (Result<Void, Error>) -> Void) {
        guard id == playbackID, current == nil, !preparing, pendingPlayback == nil,
              milliseconds.isFinite, let player, let item = player.currentItem,
              item.status == .readyToPlay, item.duration.seconds.isFinite, item.duration.seconds > 0 else {
            completion(.failure(failure("Сначала открой запись.")))
            return
        }
        let seconds = min(max(0, item.duration.seconds - 0.05), max(0, milliseconds / 1000))
        let epoch = playbackItemEpoch
        player.seek(to: CMTime(seconds: seconds, preferredTimescale: 1000),
                    toleranceBefore: .zero, toleranceAfter: .zero) { [weak self, weak player] finished in
            DispatchQueue.main.async {
                if let self, self.playbackItemEpoch == epoch, self.player === player, finished {
                    self.notify()
                }
                // A later seek can legitimately supersede this one.
                completion(.success(()))
            }
        }
    }
    #endif
    func pause() { invalidatePlaybackDownload(); player?.pause(); deactivate(); notify() }
    static func allowedURL(_ url: URL) -> Bool { url.scheme == "https" || (url.scheme == "http" && ["127.0.0.1", "localhost", "::1"].contains(url.host ?? "")) }
    #if !os(watchOS)
    enum UploadFailure: Error {
        case missing, offline, connection, http(Int), receipt
        var code: String {
            switch self {
            case .missing: return "media_missing"
            case .offline: return "media_offline"
            case .connection: return "media_connection"
            case .http(let status): return "media_http_\(status)"
            case .receipt: return "media_receipt"
            }
        }
    }

    func upload(_ id: String, url: URL, headers: [String: String], completion: @escaping (Result<Any, UploadFailure>) -> Void) {
        guard Self.validID(id), ownedByCurrentAccount(id), Self.allowedURL(url),
              headers["X-Doompile-User-ID"] == account["userId"],
              let item = metadata(id), item["status"] as? String != "recording",
              let bytes = item["bytes"] as? NSNumber, bytes.int64Value > 0,
              let info = try? files.attributesOfItem(atPath: fileURL(id).path),
              (info[.size] as? NSNumber)?.int64Value == bytes.int64Value else {
            completion(.failure(.missing))
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        headers.forEach { request.setValue($0.value, forHTTPHeaderField: $0.key) }
        request.setValue("audio/mp4", forHTTPHeaderField: "Content-Type")
        let reply: (Data?, URLResponse?, Error?) -> Void = { data, response, error in
            DispatchQueue.main.async {
                if let error {
                    completion(.failure((error as? URLError)?.code == .notConnectedToInternet ? .offline : .connection))
                    return
                }
                guard let response = response as? HTTPURLResponse else { completion(.failure(.connection)); return }
                guard (200...299).contains(response.statusCode) else { completion(.failure(.http(response.statusCode))); return }
                guard let data, let receipt = try? JSONSerialization.jsonObject(with: data) else {
                    completion(.failure(.receipt))
                    return
                }
                completion(.success(receipt))
            }
        }
        let source = fileURL(id)
        let transport = network
        Task {
            do {
                let (data, response) = try await AppUpload.send(source, size: bytes.intValue,
                                                               request: request, transport: transport)
                reply(data, response, nil)
            } catch {
                reply(nil, nil, error)
            }
        }
    }
    #endif
    private func deactivate() {
        guard current == nil, !preparing else { return }
        #if os(iOS) || os(watchOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }
    #if os(iOS) || os(watchOS)
    @objc private func interrupted(_ notification: Notification) {
        guard let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, type == AVAudioSession.InterruptionType.began.rawValue else { return }
        DispatchQueue.main.async {
            if self.current != nil { try? self.stop(interruption: "Запись прервана звонком или другим аудиоприложением. Сохранена записанная часть.") }
            self.pause()
        }
    }
    @objc private func mediaServicesReset(_ notification: Notification) {
        DispatchQueue.main.async {
            self.invalidatePlaybackDownload()
            if self.current != nil { try? self.stop(interruption: "Аудиосистема перезапущена. Сохранена записанная часть.") }
            self.clearPlayback(); self.deactivate(); self.notify()
        }
    }
    #endif
    func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        guard self.recorder === recorder else { return }
        try? stop(interruption: flag ? "Запись остановлена системой. Сохранена записанная часть." : "Ошибка аудиозаписи. Сохранена доступная часть.")
    }
    func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) { if self.recorder === recorder { try? stop(interruption: "Не удалось продолжить запись. Сохранена доступная часть.") } }
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        #if os(watchOS)
        guard self.player === player else { return }
        clearPlayback(); deactivate(); notify()
        #endif
    }
}

#if !os(watchOS)
/// Transfer large documents and recordings in order. A partial receipt never
/// marks a recording as saved. Only one part is held in memory at a time.
enum AppUpload {
    private struct Receipt: Decodable { let uploadId: String; let received: Int }
    private static let partSize = 8 * 1024 * 1024

    static func send(_ file: URL, size: Int, request: URLRequest,
                     transport: URLSession) async throws -> (Data, URLResponse) {
        guard size > partSize else { return try await transport.upload(for: request, fromFile: file) }
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var uploadId: String?
        for start in stride(from: 0, to: size, by: partSize) {
            let end = min(start + partSize, size)
            var part = request
            part.httpMethod = "POST"
            part.setValue("bytes \(start)-\(end - 1)/\(size)", forHTTPHeaderField: "Content-Range")
            part.setValue(uploadId, forHTTPHeaderField: "X-Doompile-Upload-ID")
            guard let bytes = try handle.read(upToCount: end - start), bytes.count == end - start else {
                throw CocoaError(.fileReadCorruptFile)
            }
            if end == size, let more = try handle.read(upToCount: 1), !more.isEmpty {
                throw CocoaError(.fileReadCorruptFile)
            }
            let (data, reply) = try await transport.upload(for: part, from: bytes)
            guard let response = reply as? HTTPURLResponse else { throw URLError(.badServerResponse) }
            if start == 0 && response.statusCode == 405 {
                return try await transport.upload(for: request, fromFile: file)
            }
            if !(200...299).contains(response.statusCode) || (end == size && response.statusCode == 200) {
                return (data, reply)
            }
            guard end < size, response.statusCode == 202,
                  let receipt = try? JSONDecoder().decode(Receipt.self, from: data),
                  receipt.received == end, !receipt.uploadId.isEmpty,
                  uploadId == nil || receipt.uploadId == uploadId else { throw URLError(.badServerResponse) }
            uploadId = receipt.uploadId
        }
        throw URLError(.badServerResponse)
    }
}
#endif

/// Credentials may follow same-origin redirects only; they never leave the API
/// origin selected by the authenticated application.
private final class RecordingNetworkDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let original = task.originalRequest?.url, let next = request.url,
              original.scheme == next.scheme, original.host == next.host, original.port == next.port else { completionHandler(nil); return }
        completionHandler(request)
    }
}

/// Transfer errors follow the live Watch journals through automatic retries
/// and late acknowledgements. Only a failed journal write needs a local flag.
struct WatchRecordingIssues {
    var recording: String?
    var interrupted: String?
    var disconnected = false
    var unsaved = Set<String>()

    func message(for pending: [[String: Any]], unreadable: Bool = false) -> String? {
        if let recording { return recording }
        if unreadable { return "Не удалось прочитать все записи. Проверь свободное место и открой приложение снова." }
        if let interrupted, let warning = pending.first(where: { $0["id"] as? String == interrupted })?["error"] as? String {
            return warning
        }
        let playable = pending.filter { $0["playable"] as? Bool != false }
        guard !playable.isEmpty else { return nil }
        if disconnected { return "Нет связи с iPhone. Повтори передачу позже." }
        if playable.contains(where: { unsaved.contains($0["id"] as? String ?? "") }) {
            return "Не удалось подготовить передачу. Оригинал остался на часах."
        }
        let failed = playable.filter { $0["deliveryState"] as? String == "failed" }
        guard !failed.isEmpty else { return nil }
        if failed.contains(where: { $0["deliveryError"] as? Bool == true }) {
            return "Открой Doompile на iPhone и повтори передачу. Оригинал остался на часах."
        }
        return "Не удалось передать запись. Она сохранена на часах."
    }
}
