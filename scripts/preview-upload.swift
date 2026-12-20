import AVFoundation
import Foundation

// Compiled only by the hosted iOS meeting preview on its disposable Mac.
// Use the app's URLSession transport and journal on a private copy of the
// Simulator audio. Never open the host app's standard recording directory.
@main
struct PreviewUpload {
    struct Input: Decodable {
        let directory: String
        let owner: String
        let port: Int
        let id: String
        let token: String?
    }

    static func finish(_ value: Any) -> Never {
        guard let data = try? JSONSerialization.data(withJSONObject: value) else { exit(2) }
        FileHandle.standardOutput.write(data)
        exit(0)
    }

    static func main() throws {
        let env = ProcessInfo.processInfo.environment
        guard env["GITHUB_ACTIONS"] == "true", env["PREVIEW_PLATFORM"] == "ios",
              env["PREVIEW_SCENARIO"] == "meeting", let temporary = env["RUNNER_TEMP"] else { exit(2) }
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let folder = URL(fileURLWithPath: input.directory, isDirectory: true).resolvingSymlinksInPath()
        guard folder.deletingLastPathComponent().path == URL(fileURLWithPath: temporary).resolvingSymlinksInPath().path,
              folder.lastPathComponent.hasPrefix("preview-media-"), UUID(uuidString: input.id) != nil,
              UUID(uuidString: input.owner) != nil, (1024...65535).contains(input.port) else { exit(2) }
        let suite = "DoompilePreview." + UUID().uuidString
        guard let defaults = UserDefaults(suiteName: suite) else { exit(2) }
        let store = AudioRecordingStore(directory: folder, defaults: defaults)
        let origin = "http://127.0.0.1:\(input.port)"
        store.configureAccount(input.owner, apiOrigin: origin)
        defaults.removePersistentDomain(forName: suite)
        guard store.pending().contains(where: { $0["id"] as? String == input.id }),
              let audio = try? AVAudioPlayer(contentsOf: store.fileURL(input.id)), audio.duration > 0 else { exit(2) }
        // A separate invocation is allowed to mark the local copy only after
        // the JS controller's receipt checks and a second session's GET.
        guard let token = input.token else {
            try store.markUploaded(input.id)
            guard store.metadata(input.id)?["uploaded"] as? Bool == true,
                  !store.pending().contains(where: { $0["id"] as? String == input.id }) else { exit(2) }
            finish(["marked": true])
        }
        let headers = ["Authorization": "Bearer " + token, "X-Doompile-User-ID": input.owner]
        let url = URL(string: origin + "/api/v2/media/" + input.id)!
        store.upload(input.id, url: url, headers: headers) { result in
            switch result {
            case .success(let value): finish(value)
            case .failure(let issue): finish(["error": issue.code])
            }
        }
        withExtendedLifetime(store) { dispatchMain() }
    }
}
