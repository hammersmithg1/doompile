import CryptoKit
import Foundation

/// A one-way local handoff. The extension sees an opaque current destination,
/// never an account, credentials, the notebook database or a session token.
enum SharedInbox {
    static let files = FileManager.default
    static let limit = 8192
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

    static func save(text: String, image: Data?, owner: String) throws {
        guard !text.isEmpty || image != nil, text.utf16.count <= limit, (image?.count ?? 0) <= 4 * 1024 * 1024,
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
