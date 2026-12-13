import Foundation
import React

@objc(DPSharedInbox)
final class DPSharedInbox: NSObject {
    private func perform(_ resolve: RCTPromiseResolveBlock, _ reject: RCTPromiseRejectBlock, _ action: () throws -> Any?) {
        do { resolve(try action()) }
        catch { reject("share_inbox", "Не удалось открыть сохранённые материалы.", error) }
    }

    @objc func bind(_ account: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        perform(resolve, reject) {
            try SharedInbox.bind(account)
            return true
        }
    }

    @objc func next(_ account: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        perform(resolve, reject) {
            let hash = SharedInbox.fingerprint(account)
            guard !account.isEmpty, try SharedInbox.destination() == hash else { return nil }
            let root = try SharedInbox.folder(hash)
            let paths = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
            guard let file = paths.first(where: { $0.pathExtension == "json" &&
                UUID(uuidString: $0.deletingPathExtension().lastPathComponent) != nil }) else { return nil }
            let data = try Data(contentsOf: file)
            let item = try JSONDecoder().decode([String:String].self, from: data)
            guard item["id"] == file.deletingPathExtension().lastPathComponent else { throw CocoaError(.fileReadCorruptFile) }
            return item
        }
    }

    @objc func acknowledge(_ account: String, id: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        perform(resolve, reject) {
            let hash = SharedInbox.fingerprint(account)
            guard !account.isEmpty, try SharedInbox.destination() == hash,
                  let uuid = UUID(uuidString: id), uuid.uuidString.lowercased() == id else { throw CocoaError(.fileReadCorruptFile) }
            let file = try SharedInbox.folder(hash).appendingPathComponent(id + ".json")
            try FileManager.default.removeItem(at: file)
            return true
        }
    }
}
