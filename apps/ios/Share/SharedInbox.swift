import CryptoKit
import Foundation

/// A one-way local handoff. The extension sees an opaque current destination,
/// never an account, credentials, the notebook database or a session token.
enum SharedInbox {
    static let files = FileManager.default
    static let limit = 8192
    private static let imageLimit = 4 * 1024 * 1024
    private static let options: Data.WritingOptions = [.atomic, .completeFileProtection]

    static func folder(_ owner: String? = nil) throws -> URL {
        guard var url = files.containerURL(forSecurityApplicationGroupIdentifier: "group.app.doompile") else {
            throw CocoaError(.fileNoSuchFile)
        }
        url.appendPathComponent("SharedInbox-v1", isDirectory: true)
        if let owner {
            guard owner.utf8.count == 64, owner.allSatisfy({ $0.isHexDigit }) else { throw CocoaError(.fileReadCorruptFile) }
            url.appendPathComponent(owner, isDirectory: true)
        }
        try files.createDirectory(at: url, withIntermediateDirectories: true,
                                  attributes: [.protectionKey: FileProtectionType.complete])
        return url
    }

    private static func current() throws -> URL {
        try folder().appendingPathComponent("destination")
    }

    static func bind(_ account: String) throws {
        let url = try current()
        if account.isEmpty {
            if files.fileExists(atPath: url.path) { try files.removeItem(at: url) }
            return
        }
        let hash = fingerprint(account)
        if hash != (try? destination()) { try Data(hash.utf8).write(to: url, options: options) }
    }

    static func fingerprint(_ account: String) -> String {
        SHA256.hash(data: Data(account.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    static func destination() throws -> String {
        let value = try String(contentsOf: current(), encoding: .utf8)
        guard value.utf8.count == 64, value.allSatisfy({ $0.isHexDigit }) else { throw CocoaError(.fileReadCorruptFile) }
        return value
    }

    // The host passes only the bound owner's directory listing. Keep every
    // unavailable file for retry and let the existing acknowledgement remove
    // each good item only after a durable import.
    static func next(in paths: [URL]) throws -> [String: String]? {
        var unreadable = false
        for file in paths where file.pathExtension == "json" {
            let id = file.deletingPathExtension().lastPathComponent
            guard let uuid = UUID(uuidString: id) else { continue }
            if uuid.uuidString.lowercased() == id,
               let item = try? autoreleasepool(invoking: { try read(file, id: id) }) {
                return item
            }
            unreadable = true
        }
        if unreadable { throw CocoaError(.fileReadCorruptFile) }
        return nil
    }

    private static func read(_ file: URL, id: String) throws -> [String: String] {
        let info = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        // JSONEncoder can escape each base64 slash and each UTF-16 code unit.
        let maximum = 2 * ((imageLimit + 2) / 3 * 4) + 6 * limit + 1024
        guard info.isRegularFile == true, info.isSymbolicLink == false, let size = info.fileSize,
              size <= maximum else { throw CocoaError(.fileReadCorruptFile) }
        let item = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: file))
        let dayFormat = DateFormatter()
        dayFormat.locale = Locale(identifier: "en_US_POSIX")
        dayFormat.dateFormat = "yyyy-MM-dd"
        let stamp = ISO8601DateFormatter()
        stamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard item["id"] == id, let day = item["day"], day >= "1000-01-01",
              let date = dayFormat.date(from: day), dayFormat.string(from: date) == day,
              let capturedAt = item["capturedAt"],
              stamp.date(from: capturedAt) != nil || ISO8601DateFormatter().date(from: capturedAt) != nil,
              let text = item["text"], text.utf16.count <= limit,
              item["photo"].map(validPhoto) ?? !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { throw CocoaError(.fileReadCorruptFile) }
        return item
    }

    private static func validPhoto(_ value: String) -> Bool {
        let jpeg = "data:image/jpeg;base64,"
        let png = "data:image/png;base64,"
        let prefix = value.hasPrefix(jpeg) ? jpeg : png
        guard value.hasPrefix(prefix), let bytes = Data(base64Encoded: String(value.dropFirst(prefix.count))),
              (12...imageLimit).contains(bytes.count) else { return false }
        return prefix == jpeg ? bytes.starts(with: [0xff, 0xd8, 0xff])
                              : bytes.starts(with: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    }

    static func save(text: String, image: Data?, owner: String) throws {
        guard !text.isEmpty || image != nil, text.utf16.count <= limit, (image?.count ?? 0) <= imageLimit,
              try destination() == owner else { throw CocoaError(.fileWriteUnknown) }
        let now = Date()
        let date = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: now)
        let day = String(format: "%04d-%02d-%02d", date.year!, date.month!, date.day!)
        let id = UUID().uuidString.lowercased()
        let stamp = ISO8601DateFormatter()
        stamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var item = ["id": id, "day": day, "capturedAt": stamp.string(from: now), "text": text]
        if let image { item["photo"] = "data:image/jpeg;base64," + image.base64EncodedString() }
        let file = try folder(owner).appendingPathComponent(id + ".json")
        try JSONEncoder().encode(item).write(to: file, options: options)
    }
}
