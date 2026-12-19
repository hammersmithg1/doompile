import Foundation
import ImageIO
import UniformTypeIdentifiers
import React
#if os(iOS)
import PhotosUI
import UIKit
#else
import AppKit
#endif

/// The host hands JS a bounded raster only. No library access or persistent file URL.
@objc(DPPhotos)
final class DPPhotos: NSObject {
    private var completion: ((String?, Error?) -> Void)?
#if os(iOS)
    private var presentedPicker: PHPickerViewController?
    private var loading: Progress?
    private var requestID: UUID?

    @MainActor private func finish(_ picker: PHPickerViewController) {
        guard presentedPicker === picker else { return }
        presentedPicker = nil
        completion?(nil, nil)
    }

    // The provider may still call back after cancellation. That result must
    // never settle a new picker or attach to a different draft.
    @MainActor @objc func cancelPick() {
        presentedPicker?.dismiss(animated: true)
        presentedPicker = nil
        requestID = nil
        loading?.cancel()
        loading = nil
        completion?(nil, nil)
    }
#endif

    @MainActor @objc func pick(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard completion == nil else {
            reject("photo_busy", "Сначала закончи выбор фотографии.", nil)
            return
        }
        completion = { [weak self] value, error in
            self?.completion = nil
            if let error { reject("photo_unavailable", "Не удалось открыть фотографию.", error) }
            else { resolve(value) }
        }
        #if os(iOS)
        guard let presenter = RCTPresentedViewController(), presenter.viewIfLoaded?.window != nil,
              !presenter.isBeingDismissed, presenter.presentedViewController == nil else {
            completion?(nil, CocoaError(.fileReadUnknown))
            return
        }
        var config = PHPickerConfiguration()
        config.selectionLimit = 1
        config.filter = .images
        let picker = PHPickerViewController(configuration: config)
        presentedPicker = picker
        picker.delegate = self
        // PHPicker can still be waiting for its remote UI on the next main
        // queue turn. Keep the request until a real dismissal or cancellation.
        // Daily also exposes Cancel while waiting for a presentation or file.
        presenter.present(picker, animated: true) { [weak self, weak picker] in
            guard let picker else { return }
            guard let self, self.presentedPicker === picker else {
                if !picker.isBeingDismissed { picker.dismiss(animated: false) }
                return
            }
            picker.presentationController?.delegate = self
        }
        picker.presentationController?.delegate = self
        #else
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.begin { [weak self] response in
            guard response == .OK, let url = panel.url else { self?.completion?(nil, nil); return }
            DispatchQueue.global(qos: .userInitiated).async {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                self?.prepare(url)
            }
        }
        #endif
    }

#if os(macOS)
    @objc func pastedImage(_ dataURL: String, resolver resolve: @escaping RCTPromiseResolveBlock,
                           rejecter reject: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.global(qos: .userInitiated).async {
            guard let data = PhotoData.pasted(dataURL) else {
                reject("invalid_paste", "Не удалось подготовить изображение.", nil)
                return
            }
            resolve("data:image/jpeg;base64," + data.base64EncodedString())
        }
    }
#endif

    private func prepare(_ url: URL) {
        let photo = PhotoData.encode(url).map { "data:image/jpeg;base64," + $0.base64EncodedString() }
        DispatchQueue.main.async { [weak self] in
            self?.completion?(photo, photo == nil ? CocoaError(.fileReadCorruptFile) : nil)
        }
    }
}

#if os(iOS)
extension DPPhotos: PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
    @MainActor func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        if let picker = presentationController.presentedViewController as? PHPickerViewController {
            finish(picker)
        }
    }

    @MainActor func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        guard presentedPicker === picker else { return }
        // Dismissal is no longer a cancellation once we own the provider.
        presentedPicker = nil
        picker.dismiss(animated: true)
        guard let provider = results.first?.itemProvider else { completion?(nil, nil); return }
        let token = UUID()
        self.requestID = token
        loading = provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { [weak self] url, error in
            // The provider removes this temporary file as soon as the callback returns.
            let data = url.flatMap { PhotoData.encode($0) }
            let photo = data.map { "data:image/jpeg;base64," + $0.base64EncodedString() }
            DispatchQueue.main.async {
                guard let self, self.requestID == token else { return }
                self.requestID = nil
                self.loading = nil
                self.completion?(photo, photo == nil ? error ?? CocoaError(.fileReadCorruptFile) : nil)
            }
        }
    }
}
#endif
