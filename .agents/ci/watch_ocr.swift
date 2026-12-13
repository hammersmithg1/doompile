// Host-only public Vision helper for Watch UI tests.
// Mandatory host compilation and real-image preflight must pass before live UI.
// Optional overlay annotations are zero-based indices into observations.
import Foundation
import Darwin
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import CryptoKit
import Vision
import CoreText

struct Failure: Error {
    let code: String
    let message: String
}
struct Box: Encodable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}
struct Observation: Encodable {
    let text: String
    let confidence: Double
    let normalizedBox: Box
}
struct ImageInfo: Encodable {
    let pixelWidth: Int
    let pixelHeight: Int
    let bytes: Int
    let sha256: String
    let orientation = "up"
}
struct Result: Encodable {
    let schema = 1
    let coordinateSystem = "normalized-bottom-left"
    let image: ImageInfo
    let recognitionLevel = "accurate"
    let languageCorrection = false
    let recognitionLanguages: [String]
    let visionRevision: Int
    let observations: [Observation]
}

let maxBytes = 4 * 1024 * 1024
let maxSide = 2048

@available(macOS 12.0, *)
func readPNG(_ path: String) throws -> Data {
    guard path.hasPrefix("/") else {
        throw Failure(code: "path", message: "Input must be an absolute local PNG path.")
    }
    // O_NOFOLLOW rejects a symbolic-link leaf atomically; no path is executed.
    let descriptor = Darwin.open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
    guard descriptor >= 0 else {
        throw Failure(code: "open", message: "Cannot open input as a non-symlink local file.")
    }
    let file = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    defer { try? file.close() }
    var metadata = stat()
    guard fstat(descriptor, &metadata) == 0,
          (metadata.st_mode & mode_t(S_IFMT)) == mode_t(S_IFREG),
          metadata.st_size > 0, metadata.st_size <= off_t(maxBytes) else {
        throw Failure(code: "file", message: "Input must be a regular file of 1 byte through 4 MiB.")
    }
    var data = Data()
    while data.count <= maxBytes {
        let chunk = try file.read(upToCount: min(65536, maxBytes + 1 - data.count)) ?? Data()
        if chunk.isEmpty { break }
        data.append(chunk)
    }
    guard data.count <= maxBytes else {
        throw Failure(code: "size", message: "Input exceeded 4 MiB while reading.")
    }
    guard data.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]) else {
        throw Failure(code: "format", message: "Input does not have a PNG signature.")
    }
    return data
}

@available(macOS 12.0, *)
func configuredRequest() throws -> VNRecognizeTextRequest {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    let supported = try request.supportedRecognitionLanguages()
    func language(_ base: String, preferred: String) -> String? {
        if supported.contains(preferred) { return preferred }
        return supported.sorted().first { $0.lowercased().split(separator: "-").first == Substring(base) }
    }
    let languages = [language("en", preferred: "en-US"), language("ru", preferred: "ru-RU")].compactMap { $0 }
    guard !languages.isEmpty else {
        throw Failure(code: "languages", message: "The installed Vision revision supports neither English nor Russian.")
    }
    request.recognitionLanguages = languages
    return request
}

@available(macOS 12.0, *)
func recognize(_ data: Data, using request: VNRecognizeTextRequest) throws -> Result {
    guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
          let sourceType = CGImageSourceGetType(source), sourceType as String == UTType.png.identifier,
          CGImageSourceGetCount(source) == 1,
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
          let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue,
          width > 0, height > 0, width <= maxSide, height <= maxSide else {
        throw Failure(code: "image", message: "Input must be a single PNG frame of at most 2048 by 2048 pixels.")
    }
    let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
    guard orientation == 1,
          let image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCache: false] as CFDictionary),
          image.width == width, image.height == height else {
        throw Failure(code: "orientation", message: "Input must be an upright, decodable screenshot without rotation metadata.")
    }
    try VNImageRequestHandler(cgImage: image, orientation: .up, options: [:]).perform([request])
    let results = request.results ?? []
    guard results.count <= 256 else {
        throw Failure(code: "observations", message: "More than 256 text observations; reject this frame.")
    }
    var observations: [Observation] = []
    var textBytes = 0
    for value in results {
        guard let candidate = value.topCandidates(1).first else { continue }
        guard candidate.confidence.isFinite, candidate.confidence >= 0, candidate.confidence <= 1 else {
            throw Failure(code: "confidence", message: "Vision returned invalid confidence.")
        }
        let raw = value.boundingBox
        let numbers = [raw.origin.x, raw.origin.y, raw.size.width, raw.size.height]
        guard numbers.allSatisfy({ $0.isFinite }), raw.size.width > 0, raw.size.height > 0,
              raw.width <= 1, raw.height <= 1 else {
            throw Failure(code: "bounds", message: "Vision returned invalid text dimensions.")
        }
        // The watch face can show a partial date at the edge of Smart Stack.
        // Retain visible text for ambiguity checks. An edge box cannot authorize a tap.
        let box = raw.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
        guard !box.isNull, !box.isEmpty else {
            throw Failure(code: "bounds", message: "Vision returned text outside the image.")
        }
        textBytes += candidate.string.utf8.count
        guard candidate.string.utf8.count <= 4096, textBytes <= 32768 else {
            throw Failure(code: "text", message: "Recognized text exceeded the bounded output size.")
        }
        observations.append(Observation(text: candidate.string, confidence: Double(candidate.confidence),
            normalizedBox: Box(x: Double(box.minX), y: Double(box.minY), width: Double(box.width), height: Double(box.height))))
    }
    return Result(image: ImageInfo(pixelWidth: width, pixelHeight: height, bytes: data.count,
        sha256: SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()),
        recognitionLanguages: request.recognitionLanguages, visionRevision: request.revision, observations: observations)
}

@available(macOS 12.0, *)
func writeOverlay(_ path: String, sourceData: Data, result: Result) throws {
    guard path.hasPrefix("/"), URL(fileURLWithPath: path).pathExtension.lowercased() == "png" else {
        throw Failure(code: "overlay-path", message: "Overlay output must be an absolute, new PNG path.")
    }
    let width = result.image.pixelWidth, height = result.image.pixelHeight
    guard let source = CGImageSourceCreateWithData(sourceData as CFData, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
          let canvas = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
              bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
        throw Failure(code: "overlay-image", message: "Cannot prepare a source-image overlay canvas.")
    }
    canvas.draw(image, in: CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height)))
    let annotation = CGColor(srgbRed: 1, green: 0.3, blue: 0, alpha: 1)
    canvas.setStrokeColor(annotation)
    canvas.setLineWidth(2)
    canvas.textMatrix = .identity
    let fontSize: CGFloat = 14
    let font = CTFontCreateWithName("Menlo-Bold" as CFString, fontSize, nil)
    for (index, value) in result.observations.enumerated() {
        let box = value.normalizedBox
        let rect = CGRect(x: CGFloat(box.x) * CGFloat(width), y: CGFloat(box.y) * CGFloat(height),
            width: CGFloat(box.width) * CGFloat(width), height: CGFloat(box.height) * CGFloat(height))
        canvas.stroke(rect)
        let attributes: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): annotation,
        ]
        let text = NSAttributedString(string: String(index), attributes: attributes)
        let line = CTLineCreateWithAttributedString(text as CFAttributedString)
        canvas.textPosition = CGPoint(x: max(0, min(rect.minX, CGFloat(width) - 28)),
                                      y: max(0, min(rect.maxY + 3, CGFloat(height) - fontSize - 2)))
        CTLineDraw(line, canvas)
    }
    let encoded = NSMutableData()
    guard let overlay = canvas.makeImage(),
          let destination = CGImageDestinationCreateWithData(encoded as CFMutableData, UTType.png.identifier as CFString, 1, nil) else {
        throw Failure(code: "overlay-encode", message: "Cannot prepare the PNG overlay encoder.")
    }
    CGImageDestinationAddImage(destination, overlay, nil)
    guard CGImageDestinationFinalize(destination), encoded.length <= 16 * 1024 * 1024 else {
        throw Failure(code: "overlay-size", message: "Cannot encode a bounded PNG overlay.")
    }
    // Refuse an existing file, symlink or hard link, including the source PNG.
    // The caller must additionally keep this new path inside its owned output.
    let descriptor = Darwin.open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, mode_t(0o600))
    guard descriptor >= 0 else {
        throw Failure(code: "overlay-open", message: "Overlay output must not already exist or be a symlink.")
    }
    let file = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    defer { try? file.close() }
    try file.write(contentsOf: Data(referencing: encoded))
}

struct WorkerRequest: Decodable {
    let schema: Int
    let id: String
    let input: String
    let overlay: String
}
struct WorkerResponse: Encodable {
    let schema = 1
    let id: String
    let processID = ProcessInfo.processInfo.processIdentifier
    let result: Result
}
final class BoundedLines {
    private var pending = Data()
    func next() throws -> Data? {
        while true {
            if let end = pending.firstIndex(of: 10) {
                guard end <= 8192 else { throw Failure(code: "worker-frame", message: "Worker input exceeded 8 KiB.") }
                let line = pending.prefix(upTo: end)
                pending.removeSubrange(...end)
                return Data(line)
            }
            guard pending.count <= 8192 else { throw Failure(code: "worker-frame", message: "Worker input exceeded 8 KiB.") }
            // A short NDJSON request must complete while stdin stays OPEN.
            // FileHandle may fill to count/EOF; POSIX read returns available bytes.
            var chunk = [UInt8](repeating: 0, count: 4096)
            let count = chunk.withUnsafeMutableBytes { Darwin.read(STDIN_FILENO, $0.baseAddress, $0.count) }
            if count < 0 {
                if errno == EINTR { continue }
                throw Failure(code: "worker-read", message: "Worker input read failed.")
            }
            if count == 0 {
                guard pending.isEmpty else { throw Failure(code: "worker-frame", message: "Truncated worker input.") }
                return nil
            }
            pending.append(contentsOf: chunk.prefix(count))
        }
    }
}
func workerTrace(_ phase: String, started: Date, id: String? = nil, inputBytes: Int? = nil) {
    // Only bounded phase/identity/timing metadata, never file paths or OCR text.
    var value: [String: Any] = ["workerPhase": phase,
        "processID": ProcessInfo.processInfo.processIdentifier,
        "elapsedMs": Int(Date().timeIntervalSince(started) * 1000)]
    if let id { value["id"] = id }
    if let inputBytes { value["inputBytes"] = inputBytes }
    if let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), data.count <= 512 {
        FileHandle.standardError.write(data + Data([10]))
    }
}
@available(macOS 12.0, *)
func runWorker() throws {
    // This same request/language configuration is warmed by real fixtures and
    // retained for live frames. There is no per-frame process/model startup.
    let started = Date()
    workerTrace("start", started: started)
    let request = try configuredRequest()
    workerTrace("configured", started: started)
    let reader = BoundedLines()
    var seen = Set<String>()
    workerTrace("read-loop", started: started)
    while let line = try reader.next() {
        try autoreleasepool {
            guard let object = try JSONSerialization.jsonObject(with: line) as? [String: Any],
                  Set(object.keys) == Set(["schema", "id", "input", "overlay"]) else {
                throw Failure(code: "worker-schema", message: "Invalid worker request fields.")
            }
            let value = try JSONDecoder().decode(WorkerRequest.self, from: line)
            guard value.schema == 1, let uuid = UUID(uuidString: value.id),
                  uuid.uuidString.lowercased() == value.id, seen.count < 64,
                  seen.insert(value.id).inserted else {
                throw Failure(code: "worker-id", message: "Invalid, duplicate or excessive worker request ID.")
            }
            workerTrace("request-received", started: started, id: value.id, inputBytes: line.count)
            let data = try readPNG(value.input)
            workerTrace("recognize-start", started: started, id: value.id)
            let result = try recognize(data, using: request)
            workerTrace("recognize-end", started: started, id: value.id)
            try writeOverlay(value.overlay, sourceData: data, result: result)
            workerTrace("overlay-end", started: started, id: value.id)
            let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
            let output = try encoder.encode(WorkerResponse(id: value.id, result: result))
            guard output.count <= 262144 else { throw Failure(code: "worker-output", message: "Worker response exceeded 256 KiB.") }
            FileHandle.standardOutput.write(output + Data([10]))
        }
    }
}

do {
    guard #available(macOS 12.0, *) else {
        throw Failure(code: "platform", message: "This host OCR helper requires macOS 12 or later.")
    }
    if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--worker" {
        try runWorker()
    } else {
        guard (2...3).contains(CommandLine.arguments.count) else {
            throw Failure(code: "usage", message: "Usage: WatchOCR /absolute/input.png [/absolute/new-overlay.png], or --worker")
        }
        let data = try readPNG(CommandLine.arguments[1])
        let result = try recognize(data, using: configuredRequest())
        if CommandLine.arguments.count == 3 {
            try writeOverlay(CommandLine.arguments[2], sourceData: data, result: result)
        }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        let output = try encoder.encode(result)
        FileHandle.standardOutput.write(output + Data([10]))
    }
} catch {
    let failure = error as? Failure
    let native = error as NSError
    let body: [String: Any] = ["schema": 1, "error": [
        "code": failure?.code ?? "platform",
        "message": failure?.message ?? "Host image/Vision operation failed (\(native.domain), \(native.code))."
    ]]
    if let data = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys]) {
        FileHandle.standardError.write(data + Data([10]))
    }
    Darwin.exit(1)
}
