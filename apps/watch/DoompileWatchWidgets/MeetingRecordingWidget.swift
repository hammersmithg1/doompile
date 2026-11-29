import SwiftUI
import WidgetKit

private struct RecordingEntry: TimelineEntry { let date: Date }
private struct RecordingProvider: TimelineProvider {
    func placeholder(in context: Context) -> RecordingEntry { RecordingEntry(date: Date()) }
    func getSnapshot(in context: Context, completion: @escaping (RecordingEntry) -> Void) { completion(RecordingEntry(date: Date())) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<RecordingEntry>) -> Void) {
        // Static launch control: no polling, connectivity, or microphone work in
        // the extension. The Watch app starts in the foreground when tapped.
        completion(Timeline(entries: [RecordingEntry(date: Date())], policy: .never))
    }
}
private struct MeetingRecordingWidgetView: View {
    @Environment(\.widgetFamily) private var family
    var body: some View {
        Group {
            if family == .accessoryRectangular {
                Label { VStack(alignment: .leading) { Text("Doompile").font(.headline); Text("Записать встречу").font(.caption) } } icon: { Image(systemName: "mic.fill") }
            } else if family == .accessoryInline { Label("Встреча", systemImage: "mic.fill") }
            else { Image(systemName: "mic.fill").font(.title2).widgetAccentable() }
        }
        .containerBackground(.clear, for: .widget)
        .widgetURL(URL(string: "doompile-watch://record"))
        .accessibilityLabel("Записать встречу в Doompile")
    }
}
@main
struct MeetingRecordingWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "DoompileMeetingRecording", provider: RecordingProvider()) { _ in MeetingRecordingWidgetView() }
            .configurationDisplayName("Запись встречи")
            .description("Начать запись микрофоном Apple Watch.")
            .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryRectangular, .accessoryInline])
    }
}
