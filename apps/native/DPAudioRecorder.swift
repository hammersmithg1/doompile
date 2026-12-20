import Foundation
import React
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

@objc(DPAudioRecorder)
final class DPAudioRecorder: RCTEventEmitter {
    private let store = AudioRecordingStore.shared
    private var observing = false
    #if os(macOS)
    private var sharingPicker: NSSharingServicePicker?
    #endif
    override func supportedEvents() -> [String]! { ["DoompileRecordingChanged"] }
    override func startObserving() {
        observing = true
        store.onChange = { [weak self] in
            guard let self, self.observing else { return }
            self.sendEvent(withName: "DoompileRecordingChanged", body: self.store.state())
        }
    }
    override func stopObserving() { observing = false }
    private func reject(_ reject: RCTPromiseRejectBlock, _ error: Error) {
        let detail = (error as NSError).domain == "DoompileRecording"
            ? error.localizedDescription : "Не удалось открыть аудио. Проверь доступ к файлу и свободное место."
        reject("recording_error", detail, nil)
    }
    @objc func start(_ options: NSDictionary, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        store.start(options as? [String: Any] ?? [:]) { result in switch result { case .success(let value): resolve(value); case .failure(let error): self.reject(reject, error) } }
    }
    @objc func setPaused(_ id: String, paused: Bool, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        do { try store.setPaused(id, paused: paused); resolve(nil) } catch { self.reject(reject, error) }
    }
    @objc func level(_ id: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        resolve(store.level(id))
    }
    @objc func setMode(_ kind: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { do { resolve(try store.setMode(kind)) } catch { self.reject(reject, error) } }
    @objc func stop(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { do { resolve(try store.stop()) } catch { self.reject(reject, error) } }
    @objc func cancel(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { do { try store.cancel(); resolve(nil) } catch { self.reject(reject, error) } }
    @objc func discard(_ id: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { do { try store.discard(id); resolve(nil) } catch { self.reject(reject, error) } }
    @objc func getState(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { resolve(store.state()) }
    @objc func listPending(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        let batch = store.readPending()
        if batch.unreadable { resolve(["unreadable": true, "records": batch.records] as [String: Any]) }
        else { resolve(batch.records) }
    }
    @objc func acknowledge(_ id: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        do {
            try store.acknowledge(id)
            #if os(iOS)
            DoompileWatchTransport.shared.importFinished(id, succeeded: true)
            #endif
            resolve(nil)
        } catch {
            #if os(iOS)
            DoompileWatchTransport.shared.importFinished(id, succeeded: false)
            #endif
            self.reject(reject, error)
        }
    }
    @objc func markUploaded(_ id: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { do { try store.markUploaded(id); resolve(nil) } catch { self.reject(reject, error) } }
    @objc func configureAccount(_ userId: String, apiOrigin: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        store.configureAccount(userId, apiOrigin: apiOrigin)
        #if os(iOS)
        DoompileWatchTransport.shared.configureAccount(userId, apiOrigin: apiOrigin)
        #endif
        resolve(nil)
    }
    @objc func claim(_ id: String, userId: String, apiOrigin: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { do { resolve(try store.claim(id, userId: userId, apiOrigin: apiOrigin)) } catch { self.reject(reject, error) } }
    @objc func upload(_ id: String, url: String, headers: NSDictionary, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let url = URL(string: url) else { reject("recording_error", "Некорректный адрес загрузки", nil); return }
        store.upload(id, url: url, headers: headers as? [String: String] ?? [:]) { result in
            switch result {
            case .success(let value): resolve(value)
            // Do not forward URLSession's failing URL or request credentials.
            case .failure(let error): reject(error.code, "Не удалось отправить аудио.", nil)
            }
        }
    }
    @objc func play(_ id: String, url: String?, headers: NSDictionary, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        store.play(id, remote: url.flatMap(URL.init(string:)), headers: headers as? [String: String] ?? [:]) { result in switch result { case .success(let value): resolve(value); case .failure(let error): self.reject(reject, error) } }
    }
    #if DEBUG
    @objc func resetReviewRecordings(_ ownerID: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { do { try store.resetReviewRecordings(ownerID); resolve(nil) } catch { self.reject(reject, error) } }
    #endif
    @MainActor @objc func exportRecording(_ id: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        do {
            let url = try store.exportURL(id)
            #if os(iOS)
            guard let presenter = RCTPresentedViewController() else { reject("recording_error", "Не удалось открыть меню файла", nil); return }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = presenter.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
            presenter.present(sheet, animated: true)
            #elseif os(macOS)
            guard let view = (NSApp.keyWindow ?? NSApp.mainWindow)?.contentView else { reject("recording_error", "Окно приложения недоступно", nil); return }
            let picker = NSSharingServicePicker(items: [url]); sharingPicker = picker
            picker.show(relativeTo: CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1), of: view, preferredEdge: .minY)
            #endif
            resolve(nil)
        } catch { self.reject(reject, error) }
    }
    @objc func seek(_ id: String, milliseconds: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        store.seek(id, milliseconds: milliseconds.doubleValue) { result in
            switch result {
            case .success: resolve(nil)
            case .failure(let error): self.reject(reject, error)
            }
        }
    }
    @objc func pause(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { store.pause(); resolve(store.playback) }
}
