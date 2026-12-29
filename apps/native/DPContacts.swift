import Contacts
import CryptoKit
import Foundation
import React

/// The account sync reads names only. Phone and email stay on the device
/// and are requested separately for a live search or an open card.
@objc(DPContacts)
final class DPContacts: RCTEventEmitter {
    private let queue = DispatchQueue(label: "app.doompile.contacts", qos: .userInitiated)
    private var observer: NSObjectProtocol?

    override func supportedEvents() -> [String]! { ["DoompileContactsChanged"] }
    override func startObserving() {
        observer = NotificationCenter.default.addObserver(forName: .CNContactStoreDidChange, object: nil, queue: .main) { [weak self] _ in
            self?.sendEvent(withName: "DoompileContactsChanged", body: nil)
        }
    }
    override func stopObserving() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
    }
    deinit { if let observer { NotificationCenter.default.removeObserver(observer) } }

    private static func access() -> String {
        let status = CNContactStore.authorizationStatus(for: .contacts)
        if #available(iOS 18.0, *), status == .limited { return "limited" }
        switch status {
        case .authorized: return "authorized"
        case .notDetermined: return "undetermined"
        case .denied: return "denied"
        default: return "restricted"
        }
    }

    @objc func authorization(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        resolve(Self.access())
    }

    @objc func requestAccess(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard Self.access() == "undetermined" else { resolve(Self.access()); return }
        CNContactStore().requestAccess(for: .contacts) { _, _ in
            // A limited grant and a full grant are both usable.
            resolve(Self.access())
        }
    }

    private static func displayName(_ contact: CNContact, _ formatter: CNContactFormatter) -> String {
        let parts = [formatter.string(from: contact) ?? "", contact.organizationName]
        for value in parts {
            let title = value.components(separatedBy: .whitespacesAndNewlines.union(.controlCharacters))
                .filter { !$0.isEmpty }.joined(separator: " ")
            if !title.isEmpty { return String(title.prefix(500)) }
        }
        return "Контакт без имени"
    }

    // A repeat import after an interrupted save or a lost local mapping must
    // address the same note. Never use a display name as an identity.
    private static func noteID(_ account: String, _ identifier: String) -> String {
        let input = "doompile:contacts:v1\0" + account + "\0" + identifier
        var b = Array(SHA256.hash(data: Data(input.utf8)).prefix(16))
        b[6] = (b[6] & 15) | 0x80
        b[8] = (b[8] & 63) | 0x80
        return UUID(uuid: (b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
                           b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15])).uuidString.lowercased()
    }

    @objc func names(_ account: String, resolver resolve: @escaping RCTPromiseResolveBlock,
                     rejecter reject: @escaping RCTPromiseRejectBlock) {
        queue.async {
            let access = Self.access()
            guard access == "authorized" || access == "limited" else {
                resolve(["access": access, "items": [[String: String]]()] as [String: Any])
                return
            }
            let request = CNContactFetchRequest(keysToFetch: [
                CNContactIdentifierKey as CNKeyDescriptor,
                CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
                CNContactOrganizationNameKey as CNKeyDescriptor,
            ])
            let formatter = CNContactFormatter()
            formatter.style = .fullName
            var items: [[String: String]] = []
            do {
                try CNContactStore().enumerateContacts(with: request) { contact, _ in
                    items.append(["id": contact.identifier, "name": Self.displayName(contact, formatter),
                                  "noteId": Self.noteID(account, contact.identifier)])
                }
                #if DEBUG && targetEnvironment(simulator)
                // A fresh Simulator can have an empty address book. Exercise
                // the real grant and enumeration without writing to Contacts.
                let process = ProcessInfo.processInfo
                let prefix = "doompile:v2:https://preview.invalid:contacts:"
                if process.arguments.contains("--doompile-review"), process.environment["DOOMPILE_UI_TESTING"] == "1",
                   process.environment["DOOMPILE_REVIEW_STORAGE_KEY"] == account, account.hasPrefix(prefix),
                   UUID(uuidString: String(account.dropFirst(prefix.count))) != nil {
                    for (id, name) in [("fixture-elena", "Elena Preview"), ("fixture-helen", "Helen Studio")] {
                        items.append(["id": id, "name": name, "noteId": Self.noteID(account, id)])
                    }
                }
                #endif
                let current = Self.access()
                resolve(["access": current, "items": current == access ? items : []] as [String: Any])
            } catch {
                reject("contact_access", "Не удалось прочитать контакты.", nil)
            }
        }
    }

    @objc func lookup(_ query: String, identifiers: [String], limit: NSNumber,
                      resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        queue.async {
            let access = Self.access()
            guard access == "authorized" || access == "limited" else {
                resolve(["access": access, "items": [[String: Any]]()] as [String: Any])
                return
            }
            let keys: [CNKeyDescriptor] = [
                CNContactIdentifierKey as CNKeyDescriptor,
                CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
                CNContactOrganizationNameKey as CNKeyDescriptor,
                CNContactPhoneNumbersKey as CNKeyDescriptor,
                CNContactEmailAddressesKey as CNKeyDescriptor,
            ]
            let request = CNContactFetchRequest(keysToFetch: keys)
            let details = !identifiers.isEmpty
            if details { request.predicate = CNContact.predicateForContacts(withIdentifiers: identifiers) }
            request.sortOrder = .userDefault
            let terms = query.split(whereSeparator: { $0.isWhitespace }).map(String.init)
            let digits = query.allSatisfy { $0.isNumber || $0.isWhitespace || "+().-".contains($0) }
                ? query.filter(\.isNumber) : ""
            let formatter = CNContactFormatter()
            formatter.style = .fullName
            var items: [[String: Any]] = []
            let maximum = details ? identifiers.count : min(100, max(1, limit.intValue))
            do {
                try CNContactStore().enumerateContacts(with: request) { contact, stop in
                    let phones = contact.phoneNumbers.map { $0.value.stringValue }
                    let emails = contact.emailAddresses.map { $0.value as String }
                    let displayName = Self.displayName(contact, formatter)
                    let searchable = ([displayName, contact.organizationName] + emails + phones).joined(separator: " ")
                    let matchedPhone = !digits.isEmpty && phones.contains { $0.filter(\.isNumber).contains(digits) }
                    guard matchedPhone || terms.allSatisfy({ searchable.localizedStandardContains($0) }) else { return }
                    var item: [String: Any] = ["id": contact.identifier, "name": displayName]
                    // Only a short disambiguator is needed for directory rows.
                    if let phone = phones.first {
                        item["hint"] = "••• " + String(phone.filter(\.isNumber).suffix(4))
                    } else if let email = emails.first, let at = email.firstIndex(of: "@") {
                        item["hint"] = String(email.prefix(1)) + "•••" + String(email[at...])
                    } else if displayName != contact.organizationName {
                        item["hint"] = contact.organizationName
                    }
                    if details {
                        item["phones"] = phones
                        item["emails"] = emails
                    }
                    items.append(item)
                    if items.count >= maximum { stop.pointee = true }
                }
                let current = Self.access()
                resolve(["access": current, "items": current == access ? items : []] as [String: Any])
            } catch {
                reject("contact_access", "Не удалось прочитать контакты.", nil)
            }
        }
    }
}
