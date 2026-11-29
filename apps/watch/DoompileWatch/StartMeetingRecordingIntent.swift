import AppIntents

struct StartMeetingRecordingIntent: AppIntent {
    static var title: LocalizedStringResource = "Записать встречу"
    static var description = IntentDescription("Начать запись встречи микрофоном Apple Watch.")
    static var openAppWhenRun: Bool = true
    @MainActor func perform() async throws -> some IntentResult {
        WatchRecordingModel.shared.begin()
        return .result()
    }
}
struct MeetingRecordingShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: StartMeetingRecordingIntent(), phrases: ["Записать встречу в \(.applicationName)"], shortTitle: "Записать встречу", systemImageName: "mic.fill")
    }
}
