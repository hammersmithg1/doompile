import Foundation
import ImageIO
import UniformTypeIdentifiers

/// The host picker and share extension apply the same size, orientation and
/// EXIF policy. Only re-encoded pixels cross the process boundary.
enum PhotoData {
    static func encode(_ url: URL, maxPixelSize: Int = 2400) -> Data? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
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
