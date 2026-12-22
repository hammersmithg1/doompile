import CryptoKit
import EventKit
import Foundation
import React

/// EventKit objects never leave the serial queue. Only the metadata needed to
/// display this range is bridged. Neither failed requests nor notices carry
/// personal calendar data in diagnostics.
@objc(DPCalendar)
final class DPCalendar: RCTEventEmitter {
    private let queue = DispatchQueue(label: "app.doompile.calendar", qos: .userInitiated)
    private var instance: EKEventStore?
    private var observer: NSObjectProtocol?
    private var store: EKEventStore {
        if let instance { return instance }
        let created = EKEventStore()
        instance = created
        return created
    }
    private var allowed: Bool { EKEventStore.authorizationStatus(for: .event) == .fullAccess }
    private var canUseEventKit: Bool {
        #if DEBUG && targetEnvironment(simulator)
        return !review || fixture != nil
        #else
        return !review
        #endif
    }
    private enum Failure: Error { case invalid, detached }
    private static let marker = "Открыть в Doompile\n"

    override func supportedEvents() -> [String]! { ["DoompileCalendarChanged"] }
    override func startObserving() {
        guard canUseEventKit, observer == nil else { return }
        observer = NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: nil, queue: .main) {
            [weak self] _ in
            self?.sendEvent(withName: "DoompileCalendarChanged", body: nil)
        }
    }
    override func stopObserving() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
    }
    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    @objc(authorize:resolver:rejecter:)
    func authorize(_ request: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock,
                   rejecter reject: @escaping RCTPromiseRejectBlock) {
        queue.async { [self] in
            #if DEBUG && os(macOS)
            if let fixture {
                resolve(["granted": true, "calendars": [["id": fixture.id, "title": "Личный", "source": "Mac"]]])
                return
            }
            #endif
            guard canUseEventKit else { resolve(["granted": false, "calendars": []]); return }
            if !allowed && request.boolValue {
                store.requestFullAccessToEvents { [self] _, _ in
                    queue.async { self.authorization(true, resolve, reject) }
                }
            } else {
                authorization(request.boolValue, resolve, reject)
            }
        }
    }

    private func authorization(_ request: Bool, _ resolve: RCTPromiseResolveBlock, _ reject: RCTPromiseRejectBlock) {
        guard allowed else { resolve(["granted": false, "calendars": []]); return }
        #if DEBUG && targetEnvironment(simulator)
        if let fixture, request {
            do { try seed(fixture) }
            catch { reject("calendar_test", "Не удалось создать тестовый календарь.", nil); return }
        }
        #endif
        let writable: [[String: String]] = calendars().filter { $0.allowsContentModifications }.map { calendar in
            [
                "id": calendar.calendarIdentifier,
                "title": review ? "Личный" : (calendar.title ?? "Календарь"),
                "source": review ? "iPhone" : (calendar.source?.title ?? ""),
            ]
        }.sorted { ($0["title"] ?? "").localizedCaseInsensitiveCompare($1["title"] ?? "") == .orderedAscending }
        resolve(["granted": true, "calendars": writable])
    }

    private func calendars() -> [EKCalendar] {
        let list = store.calendars(for: .event)
        #if DEBUG && targetEnvironment(simulator)
        if let fixture { return list.filter { $0.type == .local && $0.title == fixture.name } }
        #endif
        guard !review else { return [] }
        return list.filter { $0.type != .birthday }
    }

    @objc(events:end:resolver:rejecter:)
    func events(_ start: NSNumber, end: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock,
                rejecter reject: @escaping RCTPromiseRejectBlock) {
        queue.async { [self] in
            #if DEBUG && os(macOS)
            if let fixture {
                let from = fixture.start.timeIntervalSince1970 * 1000
                let event: [String: Any] = ["id": fixture.id, "calendar": "Личный", "title": fixture.title,
                    "start": from, "end": from + 1800000, "allDay": false]
                resolve([event])
                return
            }
            #endif
            guard canUseEventKit, allowed else {
                reject("calendar_denied", "Нет доступа к календарю.", nil)
                return
            }
            guard let from = date(start), let to = date(end),
                  to > from, to.timeIntervalSince(from) < 130 * 86400 else {
                reject("calendar_range", "Не удалось прочитать календарь.", nil)
                return
            }
            let selected = calendars()
            guard !selected.isEmpty else { resolve([]); return }
            let query = store.predicateForEvents(withStart: from, end: to, calendars: selected)
            let result = store.events(matching: query).compactMap(row)
            resolve(result)
        }
    }

    private func date(_ value: Any?) -> Date? {
        guard let number = value as? NSNumber, number.doubleValue.isFinite,
              abs(number.doubleValue) < 253402300800000 else { return nil }
        return Date(timeIntervalSince1970: number.doubleValue / 1000)
    }

    /// The UUID derivation also matches the manual ICS importer's stableId.
    /// Recurring instances need their original slot, even when rescheduled.
    private func opaqueID(_ input: String) -> String {
        var b = Array(SHA256.hash(data: Data(input.utf8)).prefix(16))
        b[6] = (b[6] & 15) | 0x50
        b[8] = (b[8] & 15) | 0xa0
        return UUID(uuid: (b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
                           b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15])).uuidString.lowercased()
    }

    private func meetingURL(_ value: String?) -> String? {
        guard let value, value.hasPrefix("doompile://notes/"), value.utf8.count <= 110,
              let parts = URLComponents(string: value), let note = UUID(uuidString: String(parts.path.dropFirst())),
              let block = parts.queryItems?.first?.value, let meeting = UUID(uuidString: block),
              value == "doompile://notes/\(note.uuidString.lowercased())?meeting=\(meeting.uuidString.lowercased())" else { return nil }
        return value
    }

    private func link(_ event: EKEvent) -> String? {
        if let url = meetingURL(event.url?.absoluteString) { return url }
        guard let body = descriptionText(event), body.hasPrefix(Self.marker) else { return nil }
        return meetingURL(String(body.dropFirst(Self.marker.count)))
    }

    private func descriptionText(_ event: EKEvent) -> String? {
        guard let notes = event.notes, notes.hasPrefix("Открыть в Doompile"), notes.utf8.count < 256 else { return nil }
        return notes.replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .newlines)
    }

    private func row(_ event: EKEvent) -> [String: Any]? {
        guard event.status != .canceled, let start = event.startDate, let end = event.endDate, end > start,
              !((event.attendees ?? []).contains { $0.isCurrentUser && $0.participantStatus == .declined }) else { return nil }
        let uid = event.calendarItemExternalIdentifier ?? event.calendarItemIdentifier
        let original: Date = event.occurrenceDate ?? start
        let day = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: original)
        let slot = event.isAllDay ? "\(day.year ?? 0)-\(day.month ?? 0)-\(day.day ?? 0)" : "\(Int(original.timeIntervalSince1970))"
        let suffix = event.hasRecurrenceRules || event.isDetached ? "/" + slot : ""
        let owner = uid.hasSuffix("@doompile") ? UUID(uuidString: String(uid.dropLast("@doompile".count))) : nil
        let title = (event.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var row: [String: Any] = [
            "id": opaqueID("doompile.calendar.1/" + uid + suffix),
            "icsId": owner?.uuidString.lowercased() ?? opaqueID("doompile.import.1/ics:" + uid),
            "title": title.isEmpty ? "Встреча" : String(title.prefix(180)),
            "calendar": review ? "Личный" : (event.calendar?.title ?? "Календарь"),
            "start": start.timeIntervalSince1970 * 1000,
            "end": end.timeIntervalSince1970 * 1000,
            "allDay": event.isAllDay,
        ]
        if let url = event.url, let scheme = url.scheme?.lowercased(), ["https", "http"].contains(scheme),
           url.user == nil, url.password == nil, url.absoluteString.utf8.count <= 2048 {
            row["url"] = url.absoluteString
        }
        if let url = link(event) { row["link"] = url }
        return row
    }

    private func rules(_ draft: NSDictionary) throws -> [EKRecurrenceRule]? {
        let frequency: EKRecurrenceFrequency
        let repeatType = draft["repeat"] as? String
        switch repeatType {
        case "none": return nil
        case "daily": frequency = .daily
        case "weekly", "weekdays", "fortnightly": frequency = .weekly
        case "monthly": frequency = .monthly
        case "yearly": frequency = .yearly
        default: throw Failure.invalid
        }
        let values = repeatType == "weekdays" ? "12345" : (draft["weekdays"] as? String ?? "")
        let days = try Set(values).sorted().map { value -> EKRecurrenceDayOfWeek in
            guard let index = value.wholeNumberValue, index <= 6,
                  let day = EKWeekday(rawValue: index + 1) else { throw Failure.invalid }
            return EKRecurrenceDayOfWeek(day)
        }
        let until = date(draft["until"]).map { EKRecurrenceEnd(end: $0) }
        return [EKRecurrenceRule(recurrenceWith: frequency, interval: repeatType == "fortnightly" ? 2 : 1,
                                 daysOfTheWeek: days.isEmpty ? nil : days, daysOfTheMonth: nil, monthsOfTheYear: nil,
                                 weeksOfTheYear: nil, daysOfTheYear: nil, setPositions: nil, end: until)]
    }

    @objc(save:resolver:rejecter:)
    func save(_ draft: NSDictionary, resolver resolve: @escaping RCTPromiseResolveBlock,
              rejecter reject: @escaping RCTPromiseRejectBlock) {
        queue.async { [self] in
            do {
                guard let url = meetingURL(draft["link"] as? String), let target = draft["target"] as? String,
                      let title = draft["title"] as? String, !title.isEmpty, title.count <= 180,
                      let start = date(draft["start"]), let end = date(draft["end"]), end > start,
                      let allDay = draft["allDay"] as? Bool else { throw Failure.invalid }
                #if DEBUG && os(macOS)
                if let fixture, target == fixture.id { resolve(opaqueID(url)); return }
                #endif
                guard canUseEventKit, allowed else {
                    reject("calendar_denied", "Нет доступа к календарю.", nil)
                    return
                }
                guard let calendar = calendars().first(where: { $0.calendarIdentifier == target }),
                      calendar.allowsContentModifications else { throw Failure.invalid }
                let description = Self.marker + url
                let event: EKEvent
                if let identifier = draft["identifier"] as? String {
                    // A missing event was removed or moved by the user. Never
                    // recreate it or update a different calendar/invitation.
                    guard let bound = store.event(withIdentifier: identifier),
                          bound.calendar?.calendarIdentifier == target, link(bound) == url,
                          descriptionText(bound) == description, !bound.hasAttendees, !bound.isDetached,
                          bound.status != .canceled else { throw Failure.detached }
                    event = bound
                } else {
                    // If the process ended between EventKit commit and local
                    // acknowledgement, recover the original ID without writing.
                    let query = store.predicateForEvents(withStart: start.addingTimeInterval(-86400),
                        end: end.addingTimeInterval(86400), calendars: [calendar])
                    if let prior = store.events(matching: query).first(where: { link($0) == url }) {
                        guard let identifier = prior.eventIdentifier, descriptionText(prior) == description,
                              !prior.hasAttendees else { throw Failure.detached }
                        resolve(identifier)
                        return
                    }
                    event = EKEvent(eventStore: store)
                    event.calendar = calendar
                    event.notes = description
                    event.url = URL(string: url)
                }
                let span: EKSpan = event.hasRecurrenceRules ? .futureEvents : .thisEvent
                event.title = title
                event.isAllDay = allDay
                event.startDate = start
                event.endDate = end
                event.recurrenceRules = try rules(draft)
                try store.save(event, span: span, commit: true)
                guard let identifier = event.eventIdentifier else { throw Failure.invalid }
                #if DEBUG && targetEnvironment(simulator)
                if review {
                    guard let saved = store.event(withIdentifier: identifier),
                          saved.calendar.calendarIdentifier == target, saved.notes == description,
                          saved.title == title, link(saved) == url,
                          abs(saved.startDate.timeIntervalSince(start)) < 1,
                          abs(saved.endDate.timeIntervalSince(end)) < 1 else { throw Failure.invalid }
                    if !saved.hasRecurrenceRules {
                        let query = store.predicateForEvents(withStart: start, end: end, calendars: [calendar])
                        guard store.events(matching: query).filter({ link($0) == url }).count == 1 else { throw Failure.invalid }
                    }
                }
                #endif
                resolve(identifier)
            } catch Failure.detached {
                reject("calendar_detached", "Встреча изменена в календаре.", nil)
            } catch {
                reject("calendar_save", "Не удалось сохранить событие.", nil)
            }
        }
    }

    @objc(disconnect:rejecter:)
    func disconnect(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        queue.async { [self] in
            #if DEBUG && targetEnvironment(simulator)
            if fixture != nil && allowed {
                do {
                    for item in calendars() { try store.removeCalendar(item, commit: true) }
                } catch {
                    reject("calendar_test", "Не удалось очистить тестовый календарь.", nil)
                    return
                }
            }
            #endif
            instance = nil
            resolve(true)
        }
    }

    // Only the dedicated UI case can exercise EventKit, on Simulator and
    // inside its own local calendar. macOS UI tests always use a stub.
    private let review = ProcessInfo.processInfo.arguments.contains("--doompile-review") ||
        ProcessInfo.processInfo.environment["DOOMPILE_UI_TESTING"] == "1"
    private struct Fixture {
        let id: String
        let title: String
        var name: String { "Doompile UI " + id }
        var start: Date { Calendar.current.startOfDay(for: Date()).addingTimeInterval(11 * 3600) }
    }
    private var fixture: Fixture? {
        #if DEBUG && (targetEnvironment(simulator) || os(macOS))
        let process = ProcessInfo.processInfo
        let prefix = "doompile:v2:https://preview.invalid:calendar:"
        guard process.arguments.contains("--doompile-review"), process.environment["DOOMPILE_UI_TESTING"] == "1",
              let key = process.environment["DOOMPILE_REVIEW_STORAGE_KEY"], key.hasPrefix(prefix),
              let id = UUID(uuidString: String(key.dropFirst(prefix.count))),
              let title = process.environment["DOOMPILE_REVIEW_CALENDAR_EVENT"], !title.isEmpty else { return nil }
        return Fixture(id: id.uuidString.lowercased(), title: title)
        #else
        return nil
        #endif
    }

    #if DEBUG && targetEnvironment(simulator)
    private func seed(_ fixture: Fixture) throws {
        if !calendars().isEmpty { return }
        guard let source = store.sources.first(where: { $0.sourceType == .local }) else { throw Failure.invalid }
        let calendar = EKCalendar(for: .event, eventStore: store)
        calendar.title = fixture.name
        calendar.source = source
        try store.saveCalendar(calendar, commit: true)
        let event = EKEvent(eventStore: store)
        event.calendar = calendar
        event.title = fixture.title
        event.startDate = fixture.start
        event.endDate = fixture.start.addingTimeInterval(1800)
        try store.save(event, span: .thisEvent, commit: true)
    }
    #endif
}
