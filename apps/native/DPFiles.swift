import Foundation
import UniformTypeIdentifiers
import React
#if os(iOS)
import UIKit
#else
import AppKit
#endif

// File contents stay out of the RN bridge. Use the same user-bound transport
// as note sync without cookies, URL cache, or redirects to another resource.
private final class FileTransferDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private struct FileAccount {
    let origin: String
    let token: String
    let user: String
    let folder: String?

    init?(_ options: NSDictionary) {
        guard let origin = options["apiOrigin"] as? String,
              let user = options["userId"] as? String, UUID(uuidString: user) != nil,
              let token = options["token"] as? String, !token.isEmpty else { return nil }
        var allowed = origin.hasPrefix("https://") &&
            origin == (Bundle.main.object(forInfoDictionaryKey: "DoompilePublicURL") as? String)
        #if DEBUG
        if ProcessInfo.processInfo.environment["DOOMPILE_REVIEW_STORAGE_KEY"]?.hasPrefix("doompile:v2:https://preview.invalid:files:") == true {
            allowed = origin == "http://127.0.0.1:4217"
        }
        #endif
        guard allowed else { return nil }
        self.origin = origin
        self.user = user
        self.token = token
        self.folder = options["folder"] as? String
    }

    func request(_ id: UUID) throws -> URLRequest {
        guard let url = URL(string: origin + "/api/v2/files/" + id.uuidString.lowercased()) else {
            throw URLError(.badURL)
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 1800)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue(user, forHTTPHeaderField: "X-Doompile-User-ID")
        return request
    }
}

@objc(DPFiles)
final class DPFiles: NSObject {
    private static let transport: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 1800
        return URLSession(configuration: config, delegate: FileTransferDelegate(), delegateQueue: nil)
    }()

    private var busy = false
    #if DEBUG
    private var preview: Bool {
        let env = ProcessInfo.processInfo.environment
        return env["DOOMPILE_UI_TESTING"] == "1" &&
            env["DOOMPILE_REVIEW_STORAGE_KEY"]?.hasPrefix("doompile:v2:https://preview.invalid:files:") == true
    }
    private var previewContents: Data {
        Data(repeating: 65, count: 8 * 1024 * 1024) + Data("Doompile native file preview".utf8)
    }
    #endif
    #if os(iOS)
    private var presented: UIDocumentPickerViewController?
    private var continuation: CheckedContinuation<[URL], Never>?

    @MainActor private func finish(_ picker: UIDocumentPickerViewController, _ urls: [URL]) {
        guard picker === presented else { return }
        presented = nil
        let pending = continuation
        continuation = nil
        pending?.resume(returning: urls)
    }

    @MainActor private func present(_ picker: UIDocumentPickerViewController) async throws -> [URL] {
        guard let host = RCTPresentedViewController(), host.viewIfLoaded?.window != nil,
              !host.isBeingDismissed, host.presentedViewController == nil else {
            throw CocoaError(.fileReadUnknown)
        }
        return await withCheckedContinuation { pending in
            presented = picker
            continuation = pending
            picker.delegate = self
            host.present(picker, animated: true) { [weak self, weak picker] in
                picker?.presentationController?.delegate = self
            }
            picker.presentationController?.delegate = self
        }
    }
    #endif

    @MainActor private func choose() async throws -> [URL] {
        #if os(iOS)
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: false)
        picker.allowsMultipleSelection = true
        return try await present(picker)
        #else
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.resolvesAliases = true
        return await withCheckedContinuation { pending in
            panel.begin { result in pending.resume(returning: result == .OK ? panel.urls : []) }
        }
        #endif
    }

    private func send(_ file: URL, account: FileAccount) async throws -> Bool {
        let scoped = file.startAccessingSecurityScopedResource()
        defer { if scoped { file.stopAccessingSecurityScopedResource() } }
        let info = try file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
        guard file.isFileURL, info.isRegularFile == true, info.isSymbolicLink != true, let size = info.fileSize,
              let name = file.lastPathComponent.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else {
            throw CocoaError(.fileReadUnknown)
        }
        if size > 512 * 1024 * 1024 { return false }
        var request = try account.request(UUID())
        request.httpMethod = "PUT"
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.setValue(name, forHTTPHeaderField: "X-Doompile-Filename")
        request.setValue(account.folder, forHTTPHeaderField: "X-Doompile-Folder")
        let (_, response) = try await AppUpload.send(file, size: size, request: request, transport: Self.transport)
        if (response as? HTTPURLResponse)?.statusCode == 413 { return false }
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return true
    }

    @MainActor @objc(pickAndUpload:resolver:rejecter:)
    func pickAndUpload(_ options: NSDictionary, resolver resolve: @escaping RCTPromiseResolveBlock,
                       rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard !busy, let account = FileAccount(options) else {
            reject("files_unavailable", "Не удалось открыть файлы.", nil)
            return
        }
        busy = true
        Task { @MainActor in
            defer { busy = false }
            do {
                let urls: [URL]
                #if DEBUG
                let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                defer { if preview { try? FileManager.default.removeItem(at: directory) } }
                if preview {
                    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
                    let file = directory.appendingPathComponent("Маршрут.txt")
                    try previewContents.write(to: file)
                    urls = [file]
                } else { urls = try await choose() }
                #else
                urls = try await choose()
                #endif
                var failed = 0, oversized = 0
                for url in urls {
                    do {
                        if try await send(url, account: account) == false { failed += 1; oversized += 1 }
                    } catch { failed += 1 }
                }
                resolve(["failed": failed, "oversized": oversized])
            } catch { reject("file_picker", "Не удалось выбрать файлы.", nil) }
        }
    }

    @MainActor private func save(_ source: URL, name: String) async throws {
        #if DEBUG
        if preview {
            guard try Data(contentsOf: source) == previewContents else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return
        }
        #endif
        #if os(iOS)
        let picker = UIDocumentPickerViewController(forExporting: [source], asCopy: true)
        _ = try await present(picker)
        #else
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.canCreateDirectories = true
        let destination: URL? = await withCheckedContinuation { pending in
            panel.begin { result in pending.resume(returning: result == .OK ? panel.url : nil) }
        }
        guard let destination else { return }
        try await Task.detached(priority: .userInitiated) {
            let scoped = destination.startAccessingSecurityScopedResource()
            defer { if scoped { destination.stopAccessingSecurityScopedResource() } }
            let manager = FileManager.default
            if manager.fileExists(atPath: destination.path) {
                _ = try manager.replaceItemAt(destination, withItemAt: source)
            } else {
                try manager.copyItem(at: source, to: destination)
            }
        }.value
        #endif
    }

    @MainActor @objc(download:resolver:rejecter:)
    func download(_ options: NSDictionary, resolver resolve: @escaping RCTPromiseResolveBlock,
                  rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard !busy, let account = FileAccount(options), let id = options["id"] as? String,
              let uuid = UUID(uuidString: id), let name = options["name"] as? String, !name.isEmpty,
              !name.contains("/"), name != ".", name != ".." else {
            reject("file_unavailable", "Не удалось открыть файл.", nil)
            return
        }
        busy = true
        Task { @MainActor in
            let manager = FileManager.default
            let directory = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            defer {
                busy = false
                try? manager.removeItem(at: directory)
            }
            do {
                let request = try account.request(uuid)
                let (local, response) = try await Self.transport.download(for: request)
                defer { try? manager.removeItem(at: local) }
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
                try manager.createDirectory(at: directory, withIntermediateDirectories: false)
                let filename = name.replacingOccurrences(of: ":", with: "-")
                let file = directory.appendingPathComponent(filename, isDirectory: false)
                try manager.moveItem(at: local, to: file)
                try await save(file, name: filename)
                resolve(true)
            } catch { reject("file_save", "Не удалось сохранить файл.", nil) }
        }
    }
}

#if os(iOS)
extension DPFiles: UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    @MainActor func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(controller, urls)
    }
    @MainActor func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish(controller, [])
    }
    @MainActor func presentationControllerDidDismiss(_ controller: UIPresentationController) {
        if let picker = controller.presentedViewController as? UIDocumentPickerViewController { finish(picker, []) }
    }
}
#endif
