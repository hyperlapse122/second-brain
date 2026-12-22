import Foundation

/// The server's limit for one file, `MAX_CAPTURE_FILE_BYTES` in `packages/brain-api`.
let maxFileBytes = 10_000_000

/// One thing that becomes one note.
struct SharedItem {
  struct Attachment {
    /// A copy in this extension's temporary directory, moved into the queue.
    let url: URL
    let name: String
    let mimeType: String
    let size: Int
  }

  let key = UUID().uuidString.lowercased()
  let at = SharedItem.timestamp(Date())
  var content: String?
  var title: String?
  var url: String?
  var file: Attachment?

  private static func timestamp(_ date: Date) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
  }
}

enum ShareError: Error {
  case tooLarge
  case unsupported
  case unreadable
  case storage
}
