import Foundation
import ImageIO
import UniformTypeIdentifiers

/// The host picker and share extension apply the same size, orientation and
/// EXIF policy. Only re-encoded pixels cross the process boundary.
enum PhotoData {
    static func encode(_ url: URL, maxPixelSize: Int = 2400) -> Data? {
        let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
        return thumbnail(source, maxPixelSize: maxPixelSize)
    }

#if os(macOS)
    static func pasted(_ dataURL: String) -> Data? {
        // Only a raster from the explicit paste event. Reject paths, URLs,
        // multi-item input and oversized representations.
        guard dataURL.utf8.count <= 56 * 1024 * 1024,
              let prefix = ["data:image/png;base64,", "data:image/tiff;base64,"]
                .first(where: { dataURL.hasPrefix($0) }),
              let data = Data(base64Encoded: String(dataURL.dropFirst(prefix.count))),
              data.count <= 40 * 1024 * 1024 else { return nil }
        let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
        guard let source, let kind = CGImageSourceGetType(source),
              [UTType.png.identifier, UTType.tiff.identifier].contains(kind as String) else { return nil }
        return thumbnail(source, maxPixelSize: 2400)
    }
#endif

    private static func thumbnail(_ source: CGImageSource?, maxPixelSize: Int) -> Data? {
        guard let source,
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
              ] as CFDictionary) else { return nil }
        for quality in [0.87, 0.68, 0.5] {
            let buffer = NSMutableData()
            guard let target = CGImageDestinationCreateWithData(buffer as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
            CGImageDestinationAddImage(target, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            if CGImageDestinationFinalize(target), buffer.length <= 4 * 1024 * 1024 {
                return buffer as Data
            }
        }
        return nil
    }
}
