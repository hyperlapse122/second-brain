import Foundation

/// The queue the app imports, `share-queue/<key>/item.json` beside the shared file as `file` (`src/core/share-queue.ts`).
enum ShareQueue {
  static var container: URL? { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: SharedSession.appGroup) }

  /// Built under a name the importer skips and renamed into place, so an item is there whole or not at all.
  static func write(_ item: SharedItem, destination: ShareDestination?) throws -> URL? {
    guard let container else { throw ShareError.storage }
    let files = FileManager.default
    let queue = container.appendingPathComponent("share-queue", isDirectory: true)
    let building = queue.appendingPathComponent(".tmp-\(item.key)", isDirectory: true)
    let done = queue.appendingPathComponent(item.key, isDirectory: true)
    var record: [String: Any] = ["v": 1, "key": item.key, "at": item.at, "source": "ios-share"]
    record["origin"] = destination?.origin
    record["workspace"] = destination?.workspace
    record["content"] = item.content
    record["title"] = item.title
    record["url"] = item.url
    do {
      try files.createDirectory(at: building, withIntermediateDirectories: true)
      if let file = item.file {
        try files.moveItem(at: file.url, to: building.appendingPathComponent("file"))
        record["file"] = ["name": file.name, "mimeType": file.mimeType, "size": file.size] as [String: Any]
      }
      try JSONSerialization.data(withJSONObject: record).write(to: building.appendingPathComponent("item.json"), options: .atomic)
      try files.moveItem(at: building, to: done)
    } catch {
      try? files.removeItem(at: building)
      throw ShareError.storage
    }
    return item.file.map { _ in done.appendingPathComponent("file") }
  }
}
