import Contacts
import Foundation
import React

/// Read-only, on-demand queries. No address book cache, uploads or contact notes.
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
                    let name = formatter.string(from: contact) ?? contact.organizationName
                    // A missing name is never replaced with an address or a
                    // number: selecting a person only opts in to saving a name.
                    let title = [name, contact.organizationName]
                        .map { $0.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ") }
                        .first { !$0.isEmpty }
                    guard title != nil || !phones.isEmpty || !emails.isEmpty else { return }
                    let displayName = title ?? "Контакт без имени"
                    let searchable = ([displayName, contact.organizationName] + emails + phones).joined(separator: " ")
                    let matchedPhone = !digits.isEmpty && phones.contains { $0.filter(\.isNumber).contains(digits) }
                    guard matchedPhone || terms.allSatisfy({ searchable.localizedStandardContains($0) }) else { return }
                    var item: [String: Any] = ["id": contact.identifier, "name": String(displayName.prefix(500))]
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
