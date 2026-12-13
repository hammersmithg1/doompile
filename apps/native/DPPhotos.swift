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
        guard let presenter = RCTPresentedViewController() else {
            completion?(nil, CocoaError(.fileReadUnknown))
            return
        }
        var config = PHPickerConfiguration()
        config.selectionLimit = 1
        config.filter = .images
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        presenter.present(picker, animated: true)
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
extension DPPhotos: PHPickerViewControllerDelegate {
    @MainActor func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let provider = results.first?.itemProvider else { completion?(nil, nil); return }
        provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { [weak self] url, error in
            // The provider removes this temporary file as soon as the callback returns.
            if let url { self?.prepare(url) }
            else { DispatchQueue.main.async { self?.completion?(nil, error ?? CocoaError(.fileReadUnknown)) } }
        }
    }
}
#endif
