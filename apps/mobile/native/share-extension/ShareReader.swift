import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Turns what another app handed over into items, without loading a file or a full image into memory: an extension may
/// use about 120 MB.
enum ShareReader {
  /// Extensions the server can read, as `routeAttachment` in apps/web decides them.
  private static let readable: Set<String> = [
    "pdf", "jpg", "jpeg", "png", "webp", "svg", "gif", "bmp", "html", "htm", "xml", "xlsx", "xlsm", "xlsb", "xls", "et", "docx", "ods", "odt",
    "csv", "numbers", "txt", "text", "md", "markdown", "log", "json", "ics", "yaml", "yml", "tsv",
  ]

  private enum Part {
    case page(title: String?, url: String, selection: String?)
    case link(String)
    case text(String)
    case file(SharedItem.Attachment)
  }

  static func read(_ inputs: [NSExtensionItem]) async -> (items: [SharedItem], errors: [ShareError]) {
    var parts: [Part] = []
    var errors: [ShareError] = []
    var heading: String?
    for input in inputs {
      heading = heading ?? input.attributedTitle?.string ?? input.attributedContentText?.string
      for provider in input.attachments ?? [] {
        do {
          parts.append(try await part(provider))
        } catch {
          errors.append(error as? ShareError ?? .unreadable)
        }
      }
    }
    return (assemble(parts, heading: heading), errors)
  }

  /// Files become one item each. A page, a link, and text belong together: one item, or the caption of the first file.
  private static func assemble(_ parts: [Part], heading: String?) -> [SharedItem] {
    var title: String?
    var url: String?
    var texts: [String] = []
    var files: [SharedItem.Attachment] = []
    for part in parts {
      switch part {
      case .page(let pageTitle, let pageURL, let selection):
        title = pageTitle
        url = pageURL
        if let selection, !selection.isEmpty { texts.append(selection) }
      case .link(let link): url = url ?? link
      case .text(let text): texts.append(text)
      case .file(let file): files.append(file)
      }
    }
    if url != nil, title == nil, let heading = heading?.trimmingCharacters(in: .whitespacesAndNewlines), !heading.isEmpty, !heading.contains("\n"), heading != url {
      title = heading
    }
    // Apps often send the link again as the text.
    var lines: [String] = []
    if let title, url != nil { lines.append(title) }
    lines += texts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty && $0 != url && $0 != title }
    if let url, !lines.contains(where: { $0.contains(url) }) { lines.append(url) }
    let content = lines.isEmpty ? nil : lines.joined(separator: "\n\n")

    if files.isEmpty {
      guard let content else { return [] }
      return [SharedItem(content: content, title: url == nil ? nil : title, url: url)]
    }
    return files.enumerated().map { index, file in SharedItem(content: index == 0 ? content : nil, file: file) }
  }

  private static func part(_ provider: NSItemProvider) async throws -> Part {
    func has(_ type: UTType) -> Bool { provider.hasItemConformingToTypeIdentifier(type.identifier) }

    if has(.propertyList), let page = try await page(provider) { return page }
    if has(.movie) || has(.audio) { throw ShareError.unsupported }
    if has(.image) { return .file(try await image(provider)) }
    if has(.pdf) { return .file(try await file(provider, type: .pdf)) }
    if has(.fileURL) {
      guard let url = try await provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier) as? URL else { throw ShareError.unreadable }
      return .file(try copy(url, name: provider.suggestedName ?? url.lastPathComponent, type: nil))
    }
    if has(.url) {
      guard let url = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL else { throw ShareError.unreadable }
      return url.isFileURL ? .file(try copy(url, name: url.lastPathComponent, type: nil)) : .link(url.absoluteString)
    }
    if has(.plainText) {
      let value = try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier)
      if let text = value as? String { return .text(text) }
      if let data = value as? Data, let text = String(data: data, encoding: .utf8) { return .text(text) }
      if let url = value as? URL { return .file(try copy(url, name: url.lastPathComponent, type: .plainText)) }
      throw ShareError.unreadable
    }
    return .file(try await file(provider, type: .data))
  }

  private static func page(_ provider: NSItemProvider) async throws -> Part? {
    let value = try await provider.loadItem(forTypeIdentifier: UTType.propertyList.identifier)
    guard let dictionary = value as? [String: Any], let results = dictionary[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any], let url = results["url"] as? String
    else { return nil }
    return .page(title: results["title"] as? String, url: url, selection: results["selection"] as? String)
  }

  /// The file the provider hands out is deleted when the handler returns, so it is used inside it.
  private static func withFile<T>(_ provider: NSItemProvider, type: UTType, _ use: @escaping (URL) throws -> T) async throws -> T {
    try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
        guard let url else { return continuation.resume(throwing: error ?? ShareError.unreadable) }
        continuation.resume(with: Result { try use(url) })
      }
    }
  }

  private static func file(_ provider: NSItemProvider, type: UTType) async throws -> SharedItem.Attachment {
    let concrete = provider.registeredTypeIdentifiers.compactMap { UTType($0) }.first { $0.conforms(to: type) } ?? type
    return try await withFile(provider, type: concrete) { url in
      try copy(url, name: provider.suggestedName ?? url.lastPathComponent, type: concrete)
    }
  }

  private static func image(_ provider: NSItemProvider) async throws -> SharedItem.Attachment {
    let concrete = provider.registeredTypeIdentifiers.compactMap { UTType($0) }.first { $0.conforms(to: .image) } ?? .image
    let name = provider.suggestedName
    do {
      return try await withFile(provider, type: concrete) { url in try picture(url, name: name ?? url.lastPathComponent, type: concrete) }
    } catch ShareError.unreadable {
      // A screenshot can arrive as an image object with no file behind it.
      let value = try await provider.loadItem(forTypeIdentifier: concrete.identifier)
      guard let image = value as? UIImage, let data = image.pngData() else { throw ShareError.unreadable }
      let url = temporary()
      try data.write(to: url)
      return try picture(url, name: name ?? "image", type: .png)
    }
  }

  /// HEIC is not readable by the server, and a photo is far larger than its text needs: a JPEG of at most 2048 points
  /// a side. GIF and SVG are kept as they are.
  private static func picture(_ url: URL, name: String, type: UTType) throws -> SharedItem.Attachment {
    if type.conforms(to: .gif) || type.conforms(to: .svg) { return try copy(url, name: name, type: type) }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 2048,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil), let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    else { throw ShareError.unreadable }
    let output = temporary()
    guard
      let context = CGContext(
        data: nil, width: thumbnail.width, height: thumbnail.height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue),
      let destination = CGImageDestinationCreateWithURL(output as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
    else { throw ShareError.storage }
    // JPEG has no transparency: what was transparent turns white, not black.
    let bounds = CGRect(x: 0, y: 0, width: thumbnail.width, height: thumbnail.height)
    context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    context.fill(bounds)
    context.draw(thumbnail, in: bounds)
    guard let flat = context.makeImage() else { throw ShareError.storage }
    CGImageDestinationAddImage(destination, flat, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { throw ShareError.storage }
    return try attachment(output, name: (name as NSString).deletingPathExtension + ".jpg", type: .jpeg)
  }

  private static func temporary() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  }

  private static func copy(_ url: URL, name: String, type: UTType?) throws -> SharedItem.Attachment {
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    var full = name
    let known = readable.contains((full as NSString).pathExtension.lowercased())
    if !known {
      // A suggested name often has no extension, and the server reads a PDF or an Office file by it.
      let source = url.pathExtension.lowercased()
      if let fromType = type?.preferredFilenameExtension, readable.contains(fromType) {
        full += "." + fromType
      } else if readable.contains(source) {
        full += "." + source
      } else if type?.conforms(to: .text) == true {
        full += ".txt"
      } else {
        throw ShareError.unsupported
      }
    }
    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    if size > maxFileBytes { throw ShareError.tooLarge }
    let target = temporary()
    do { try FileManager.default.copyItem(at: url, to: target) } catch { throw ShareError.storage }
    return try attachment(target, name: full, type: UTType(filenameExtension: (full as NSString).pathExtension) ?? type)
  }

  private static func attachment(_ url: URL, name: String, type: UTType?) throws -> SharedItem.Attachment {
    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    if size > maxFileBytes { throw ShareError.tooLarge }
    // The name is a file name on disk: no separators, and short enough to write.
    // Composed, as typed text is: file providers hand out Korean names decomposed.
    let clean = name.precomposedStringWithCanonicalMapping.components(separatedBy: CharacterSet(charactersIn: "/\\").union(.controlCharacters)).joined(separator: "_")
    var trimmed = String(clean.drop { $0 == "." }.suffix(80))
    // The server takes at most 255 UTF-16 units. Cutting from the front keeps the extension.
    while trimmed.utf16.count > 255 { trimmed.removeFirst() }
    return SharedItem.Attachment(url: url, name: trimmed.isEmpty ? "file" : trimmed, mimeType: type?.preferredMIMEType ?? "application/octet-stream", size: size)
  }
}
