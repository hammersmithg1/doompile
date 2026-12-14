import SwiftUI

@main
struct DoompileWatchApp: App {
    @StateObject private var model = WatchRecordingModel.shared
    @Environment(\.scenePhase) private var scenePhase
    var body: some Scene {
        WindowGroup {
            RecordingView(model: model)
                .onOpenURL { url in
                    #if DEBUG
                    if model.applyReviewAccountURL(url) { return }
                    #endif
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
    private var hasPending: Bool { !model.pending.isEmpty }

    private var header: some View {
        HStack(spacing: 5) {
            if model.recording != nil {
                Image(systemName: "mic.fill").foregroundStyle(lime).accessibilityHidden(true)
            } else {
                Image(systemName: "calendar").accessibilityHidden(true)
            }
            Text("Встреча").font(.headline)
        }
        .foregroundStyle(.secondary)
    }

    private var start: some View {
        Button(action: model.begin) {
            VStack(spacing: 5) {
                if !hasPending {
                    Image(systemName: "mic.fill").font(.system(size: 29)).accessibilityHidden(true)
                }
                Text(model.starting ? "Подключение…" : "Записать встречу")
                    .font(.headline).multilineTextAlignment(.center)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, hasPending ? 6 : 12)
            .frame(maxWidth: .infinity, minHeight: 48)
            .foregroundStyle(.black)
            .background(lime, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(model.starting)
        .accessibilityIdentifier("watch-start-recording")
    }

    @ViewBuilder private var queue: some View {
        if model.hasUnfinishedFiles {
            Text("Незавершённые файлы останутся на часах.")
                .font(.caption2).foregroundStyle(.secondary)
        }
        if let status = model.transferStatus {
            Text(status)
                .font(.caption2).foregroundStyle(.secondary)
                .accessibilityIdentifier("watch-queue-status")
            Button(action: model.retryTransfers) {
                Text("Повторить передачу")
                    .font(.footnote.weight(.medium))
                    .padding(.horizontal, 10)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(Color.white.opacity(0.14), in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("watch-retry-transfer")
        }
    }

    var body: some View {
        ScrollView {
            VStack(spacing: model.recording == nil && hasPending ? 5 : 8) {
                if let recording = model.recording {
                    header
                    if dimmed {
                        Text("Запись идёт").font(.title3.bold())
                    } else if let string = recording["startedAt"] as? String, let date = AudioRecordingStore.parseTimestamp(string) {
                        Text(date, style: .timer)
                            .font(.system(size: 34, weight: .semibold, design: .rounded)).monospacedDigit()
                            .accessibilityLabel("Длительность записи")
                    }
                    Text("Можно опустить руку").font(.footnote).foregroundStyle(.secondary)
                } else {
                    header
                    start
                    if hasPending {
                        Text("На часах: \(model.pending.count)")
                            .font(.footnote).foregroundStyle(.secondary)
                            .accessibilityValue(model.lastSavedDescription)
                        queue
                    } else {
                        Text("Запись сохранится на часах. iPhone может быть не рядом.")
                            .font(.caption2).foregroundStyle(.secondary)
                    }
                }
                if let error = model.error {
                    Text(error).font(.caption2).foregroundStyle(.red)
                }
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 5)
        }
        .background(Color.black)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if model.recording != nil {
                Button(action: model.finish) {
                    Label("Завершить", systemImage: "stop.fill")
                        .font(.headline).frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(.black).background(lime, in: Capsule())
                }
                .buttonStyle(.plain).padding(.horizontal, 16).padding(.vertical, 4)
                .background(Color.black)
                .accessibilityIdentifier("watch-finish-recording")
            }
        }
        .onAppear { model.becameActive() }
    }
}
