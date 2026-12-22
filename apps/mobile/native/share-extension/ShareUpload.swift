import Foundation

/// The queue remains authoritative. A retry with the same key returns the same note.
enum ShareUpload {
  static func start(
    _ items: [(item: SharedItem, file: URL?)], destination: ShareDestination, store: SharedSession, expectedId: UUID
  ) async {
    guard let container = ShareQueue.container, let origin = URL(string: destination.origin) else { return }
    let folder = container.appendingPathComponent("share-upload", isDirectory: true)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

    // Limit the work done inside the share sheet. The app sends the rest later.
    var budget = maxFileBytes
    var uploads: [(URLRequest, URL)] = []
    for (item, file) in items {
      if let size = item.file?.size {
        if size > budget { continue }
        budget -= size
      }
      let body = folder.appendingPathComponent(item.key)
      let contentType: String
      var meta: [String: Any] = ["source": "ios-share", "once": ["key": item.key, "at": item.at]]
      meta["workspace"] = destination.workspace
      meta["content"] = item.content
      meta["title"] = item.title
      do {
        if let attachment = item.file, let file {
          // The server takes the file's name from here, as the app sends it.
          meta["name"] = attachment.name
          contentType = try writeMultipart(to: body, meta: meta, file: file, attachment: attachment, boundary: "----brain-\(item.key)")
        } else {
          // The server refuses a longer URL, and the text already holds it.
          if let url = item.url, url.utf16.count <= 2000 { meta["url"] = url }
          try JSONSerialization.data(withJSONObject: meta).write(to: body)
          contentType = "application/json"
        }
      } catch {
        continue
      }
      var request = URLRequest(url: origin.appendingPathComponent(item.file == nil ? "api/v1/capture" : "api/v1/capture/file"))
      request.httpMethod = "POST"
      request.setValue(contentType, forHTTPHeaderField: "Content-Type")
      uploads.append((request, body))
    }
    guard !uploads.isEmpty else { return }

    let deadline = ProcessInfo.processInfo.systemUptime + 3
    for (var request, body) in uploads {
      do {
        try await store.withUploadToken(expectedId: expectedId) { token in
          let remaining = deadline - ProcessInfo.processInfo.systemUptime
          guard remaining > 0 else { return }
          let configuration = URLSessionConfiguration.ephemeral
          configuration.timeoutIntervalForResource = remaining
          let client = URLSession(configuration: configuration)
          defer { client.invalidateAndCancel() }
          request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
          _ = try await client.upload(for: request, fromFile: body)
        }
      } catch {
        return
      }
    }
  }

  /// The file is copied through in pieces, never whole in memory.
  private static func writeMultipart(to body: URL, meta: [String: Any], file: URL, attachment: SharedItem.Attachment, boundary: String) throws -> String {
    FileManager.default.createFile(atPath: body.path, contents: nil)
    let output = try FileHandle(forWritingTo: body)
    let input = try FileHandle(forReadingFrom: file)
    defer {
      try? output.close()
      try? input.close()
    }
    let name = attachment.name.replacingOccurrences(of: "\"", with: "%22")
    try output.write(contentsOf: Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"meta\"\r\n\r\n".utf8))
    try output.write(contentsOf: JSONSerialization.data(withJSONObject: meta))
    try output.write(
      contentsOf: Data("\r\n--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: \(attachment.mimeType)\r\n\r\n".utf8))
    while let chunk = try input.read(upToCount: 256 * 1024), !chunk.isEmpty {
      try output.write(contentsOf: chunk)
    }
    try output.write(contentsOf: Data("\r\n--\(boundary)--\r\n".utf8))
    return "multipart/form-data; boundary=\(boundary)"
  }
}
