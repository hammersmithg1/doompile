import SwiftUI

@main
struct DoompileWatchApp: App {
    @StateObject private var model = WatchRecordingModel.shared
    @Environment(\.scenePhase) private var scenePhase
    var body: some Scene {
        WindowGroup {
            RecordingView(model: model)
                .onOpenURL { url in
                    guard url.scheme == "doompile-watch", url.host == "record" else { return }
                    model.requestStart()
                    if scenePhase == .active { model.consumeStartRequest() }
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { model.becameActive(); model.consumeStartRequest() }
                }
        }
        .backgroundTask(.watchConnectivity) { await model.handleBackgroundConnectivity() }
    }
}

private struct RecordingView: View {
    @ObservedObject var model: WatchRecordingModel
    @Environment(\.isLuminanceReduced) private var dimmed
    private let lime = Color("RecordingAccent")
    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                HStack(spacing: 5) { Image(systemName: "calendar"); Text("Встреча").font(.headline) }
                    .foregroundStyle(.secondary)
                if let recording = model.recording {
                    Image(systemName: "mic.fill").font(.system(size: 29)).foregroundStyle(lime)
                    if dimmed {
                        Text("Запись идёт").font(.title3.bold())
                    } else if let string = recording["startedAt"] as? String, let date = AudioRecordingStore.parseTimestamp(string) {
                        Text(date, style: .timer).font(.system(size: 32, weight: .semibold, design: .rounded)).monospacedDigit()
                            .accessibilityLabel("Длительность записи")
                    }
                    Text("Можно опустить руку").font(.footnote).foregroundStyle(.secondary)
                    Button(action: model.finish) { Label("Завершить", systemImage: "stop.fill").frame(maxWidth: .infinity) }
                        .tint(lime).foregroundStyle(.black).buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("watch-finish-recording")
                } else {
                    Button(action: model.begin) {
                        VStack(spacing: 8) { Image(systemName: "mic.fill").font(.system(size: 35)); Text(model.starting ? "Подключение…" : "Записать встречу").font(.headline).multilineTextAlignment(.center) }
                            .frame(maxWidth: .infinity).padding(.vertical, 13)
                    }
                    .tint(lime).foregroundStyle(.black).buttonStyle(.borderedProminent).disabled(model.starting)
                    .accessibilityIdentifier("watch-start-recording")
                    if !model.pending.isEmpty {
                        Text("На часах: \(model.pending.count)").font(.footnote).foregroundStyle(.secondary)
                        Text("Записи сохранятся здесь до подтверждения iPhone.").font(.caption2).foregroundStyle(.secondary).multilineTextAlignment(.center)
                        Button("Повторить передачу", action: model.retryTransfers).font(.footnote)
                    } else {
                        Text("Запись сохранится на часах. iPhone может быть не рядом.")
                            .font(.caption2).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    }
                    if model.hasUnassigned { Text("Аккаунт для записи можно выбрать на iPhone.").font(.caption2).foregroundStyle(.secondary).multilineTextAlignment(.center) }
                }
                if let error = model.error { Text(error).font(.caption2).foregroundStyle(.red).multilineTextAlignment(.center) }
            }
            .padding(.horizontal, 5)
        }
        .background(Color.black)
        .onAppear { model.becameActive() }
    }
}
