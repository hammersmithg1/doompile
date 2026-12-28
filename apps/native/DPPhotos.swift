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

/// File and photo choices are scoped to a single explicit user action.
@objc(DPPhotos)
final class DPPhotos: NSObject {
    private var completion: ((String?, Error?) -> Void)?
    private var requestID: UUID?
    private var documentBusy = false
#if os(iOS)
    private var documentPicker: UIDocumentPickerViewController?
    private var pickedFiles: (([URL]) -> Void)?
#endif
#if os(iOS)
    private var presentedPicker: PHPickerViewController?
    private var loading: Progress?

    @MainActor private func finish(_ picker: PHPickerViewController) {
        guard presentedPicker === picker else { return }
        presentedPicker = nil
        completion?(nil, nil)
    }
#else
    private var presentedPanel: NSOpenPanel?
#endif

    // Both the panel and a background decoder may still call back after
    // cancellation. Invalidate their request before dismissing the picker.
    @MainActor @objc func cancelPick() {
        requestID = nil
        #if os(iOS)
        presentedPicker?.dismiss(animated: true)
        presentedPicker = nil
        loading?.cancel()
        loading = nil
        #else
        let panel = presentedPanel
        presentedPanel = nil
        panel?.cancel(nil)
        #endif
        completion?(nil, nil)
    }

    @MainActor @objc func pick(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard !documentBusy, completion == nil else {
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
        let token = UUID()
        requestID = token
        presentedPanel = panel
        panel.begin { [weak self] response in
            guard let self, self.requestID == token else { return }
            let selected = response == .OK ? self.presentedPanel?.url : nil
            self.presentedPanel = nil
            guard let url = selected else {
                self.requestID = nil
                self.completion?(nil, nil)
                return
            }
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                self?.prepare(url, token: token)
            }
        }
        #endif
    }

    // The host reads only files explicitly selected by the user. Filenames
    // and bounded bytes cross the bridge. Paths and bookmarks stay here.
    @MainActor @objc func pickFiles(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard !documentBusy, completion == nil else {
            reject("picker_busy", "Сначала закончи выбор файла.", nil)
            return
        }
        documentBusy = true
        let finish: ([URL]) -> Void = { [weak self] urls in
            guard let self else { return }
            if urls.isEmpty {
                self.documentBusy = false
                resolve([])
                return
            }
            DispatchQueue.global(qos: .userInitiated).async {
                let files = try? Self.readFiles(urls)
                DispatchQueue.main.async {
                    self.documentBusy = false
                    if let files { resolve(files) }
                    else { reject("file_unavailable", "Не удалось прочитать вложение.", nil) }
                }
            }
        }
        #if os(iOS)
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: false)
        picker.allowsMultipleSelection = true
        show(picker, finish: finish, fail: { reject("picker_failed", "Не удалось открыть файлы.", nil) })
        #else
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.resolvesAliases = false
        panel.begin { response in finish(response == .OK ? panel.urls : []) }
        #endif
    }

    private static let maximum = 16 * 1024 * 1024
    private static func readFiles(_ urls: [URL]) throws -> [[String: String]] {
        guard urls.count <= 8 else { throw CocoaError(.fileReadTooLarge) }
        var remaining = maximum
        return try urls.map { url in
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            var issue: NSError?
            var file: [String: String]?
            NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges, error: &issue) { readable in
                guard readable.isFileURL,
                      let info = try? readable.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
                      info.isRegularFile == true, info.isSymbolicLink != true,
                      let bytes = info.fileSize, bytes > 0 else { return }
                let data: Data
                let mime: String
                let formats = ["jpg", "jpeg", "heic", "heif", "png", "webp", "gif", "tiff", "tif", "avif", "bmp"]
                if formats.contains(readable.pathExtension.lowercased()) {
                    guard bytes <= 40 * 1024 * 1024, let picture = PhotoData.encode(readable) else { return }
                    data = picture
                    mime = "image/jpeg"
                } else {
                    guard bytes <= remaining, let handle = try? FileHandle(forReadingFrom: readable) else { return }
                    defer { try? handle.close() }
                    guard let blob = try? handle.read(upToCount: bytes + 1), blob.count == bytes else { return }
                    data = blob
                    mime = "application/octet-stream"
                }
                guard data.count <= remaining else { return }
                remaining -= data.count
                file = ["name": url.lastPathComponent, "data": "data:" + mime + ";base64," + data.base64EncodedString()]
            }
            guard issue == nil, let file else { throw CocoaError(.fileReadUnknown) }
            return file
        }
    }

    @MainActor @objc func exportFile(_ name: String, encoded: String, resolver resolve: @escaping RCTPromiseResolveBlock,
                                     rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard !documentBusy, completion == nil, !name.isEmpty, name.utf8.count <= 255,
              !name.hasPrefix("."), (name as NSString).lastPathComponent == name,
              name.rangeOfCharacter(from: CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/:\\"))) == nil,
              encoded.utf8.count <= (Self.maximum + 2) / 3 * 4 else {
            reject("invalid_file", "Проверь вложение.", nil)
            return
        }
        let failed = { reject("export_failed", "Не удалось сохранить вложение.", nil) }
        documentBusy = true
        #if os(iOS)
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let url = dir.appendingPathComponent(name, isDirectory: false)
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                guard let data = Data(base64Encoded: encoded), !data.isEmpty, data.count <= Self.maximum else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
                try data.write(to: url, options: [.atomic, .completeFileProtection])
                DispatchQueue.main.async {
                    let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
                    self.show(picker, finish: { urls in
                        try? FileManager.default.removeItem(at: dir)
                        self.documentBusy = false
                        resolve(!urls.isEmpty)
                    }, fail: {
                        try? FileManager.default.removeItem(at: dir)
                        failed()
                    })
                }
            } catch {
                try? FileManager.default.removeItem(at: dir)
                DispatchQueue.main.async { self.documentBusy = false; failed() }
            }
        }
        #else
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.canCreateDirectories = true
        panel.isExtensionHidden = false
        panel.begin { response in
            guard response == .OK, let url = panel.url else {
                self.documentBusy = false
                resolve(false)
                return
            }
            DispatchQueue.global(qos: .userInitiated).async {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                do {
                    guard let data = Data(base64Encoded: encoded), !data.isEmpty, data.count <= Self.maximum else {
                        throw CocoaError(.fileReadCorruptFile)
                    }
                    try data.write(to: url, options: .atomic)
                    DispatchQueue.main.async { self.documentBusy = false; resolve(true) }
                } catch {
                    DispatchQueue.main.async { self.documentBusy = false; failed() }
                }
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

    private func prepare(_ url: URL, token: UUID) {
        let photo = PhotoData.encode(url).map { "data:image/jpeg;base64," + $0.base64EncodedString() }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.requestID == token else { return }
            self.requestID = nil
            self.completion?(photo, photo == nil ? CocoaError(.fileReadCorruptFile) : nil)
        }
    }
#endif
}

#if os(iOS)
extension DPPhotos: UIDocumentPickerDelegate {
    @MainActor private func show(_ picker: UIDocumentPickerViewController,
                                 finish: @escaping ([URL]) -> Void, fail: () -> Void) {
        guard let presenter = RCTPresentedViewController(), presenter.viewIfLoaded?.window != nil,
              !presenter.isBeingDismissed, presenter.presentedViewController == nil else {
            documentBusy = false
            fail()
            return
        }
        pickedFiles = finish
        documentPicker = picker
        picker.delegate = self
        presenter.present(picker, animated: true)
        picker.presentationController?.delegate = self
    }

    @MainActor func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard documentPicker === controller else { return }
        let callback = pickedFiles
        pickedFiles = nil
        documentPicker = nil
        callback?(urls)
    }

    @MainActor func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        documentPicker(controller, didPickDocumentsAt: [])
    }
}
#endif

#if os(iOS)
extension DPPhotos: PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
    @MainActor func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        if let document = presentationController.presentedViewController as? UIDocumentPickerViewController {
            documentPickerWasCancelled(document)
        } else if let picker = presentationController.presentedViewController as? PHPickerViewController {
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
