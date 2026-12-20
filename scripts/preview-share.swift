import Foundation

// Run in the selected iOS simulator. Never open its actual App Group.
@main
struct ShareQueueProbe {
    private enum Failure: Error { case selection }

    static func main() {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try files.createDirectory(at: root, withIntermediateDirectories: false)
            do { try check(in: root) }
            catch {
                try? files.removeItem(at: root)
                throw error
            }
            try files.removeItem(at: root)
            print("Share queue probe passed")
        } catch {
            print("Share queue probe failed")
            exit(1)
        }
    }

    private static func check(in root: URL) throws {
        let files = FileManager.default
        let owner = root.appendingPathComponent("owner", isDirectory: true)
        try files.createDirectory(at: owner, withIntermediateDirectories: false)
        func path() -> URL { owner.appendingPathComponent(UUID().uuidString.lowercased() + ".json") }
        func write(_ url: URL, fields: [String: String] = [:]) throws -> [String: String] {
            var item = ["id": url.deletingPathExtension().lastPathComponent,
                        "capturedAt": "2026-12-20T08:00:00.000Z", "day": "2026-12-20", "text": "fixture"]
            item.merge(fields) { _, value in value }
            try JSONEncoder().encode(item).write(to: url, options: .atomic)
            return item
        }
        let missing = path(), corrupt = path(), mismatch = path(), linked = path()
        let invalidDay = path(), invalidStamp = path(), empty = path(), invalidPhoto = path()
        let first = path(), second = path()
        let text = try write(first)
        let photo = try write(second, fields: ["text": "", "photo": "data:image/jpeg;base64,/9j/AAAAAAAAAAAA"])
        try Data([0]).write(to: corrupt)
        _ = try write(mismatch, fields: ["id": first.deletingPathExtension().lastPathComponent])
        _ = try write(invalidDay, fields: ["day": "2026-02-31"])
        _ = try write(invalidStamp, fields: ["capturedAt": "invalid"])
        _ = try write(empty, fields: ["text": "  "])
        _ = try write(invalidPhoto, fields: ["photo": "data:image/jpeg;base64,invalid"])
        let otherOwner = root.appendingPathComponent(linked.lastPathComponent)
        _ = try write(otherOwner)
        try files.createSymbolicLink(at: linked, withDestinationURL: otherOwner)

        let blocked = [missing, corrupt, mismatch, linked, invalidDay, invalidStamp, empty, invalidPhoto]
        let pending = blocked + [first, second]
        guard try SharedInbox.next(in: pending) == text,
              try SharedInbox.next(in: pending) == text,
              try SharedInbox.next(in: blocked + [second]) == photo,
              try Data(contentsOf: corrupt) == Data([0]),
              try SharedInbox.next(in: [owner.appendingPathComponent("unrelated.json")]) == nil
        else { throw Failure.selection }
        do {
            _ = try SharedInbox.next(in: blocked)
            throw Failure.selection
        } catch let error as CocoaError where error.code == .fileReadCorruptFile {}
        let recovered = try write(missing)
        guard try SharedInbox.next(in: pending) == recovered else { throw Failure.selection }
    }
}
