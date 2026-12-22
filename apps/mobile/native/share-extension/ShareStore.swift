import Foundation
import Security

/// What the app shares with this extension: an App Group, also used as the keychain access group.
let appGroup = Bundle.main.object(forInfoDictionaryKey: "BrainAppGroup") as? String ?? ""

/// Written by the app (`src/data/share-config.ts`) while signed in. The refresh token is never here: only the app renews.
struct ShareConfig: Decodable {
  let origin: String
  let accessToken: String
  /// Milliseconds since the epoch.
  let expiresAt: Double
  let workspace: String?

  var tokenIsFresh: Bool { expiresAt / 1000 > Date().timeIntervalSince1970 + 30 }

  static func load() -> ShareConfig? {
    let account = Data("shareConfig".utf8)
    // The attributes `expo-secure-store` writes for `keychainService: "share"`.
    let query: [CFString: Any] = [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: "share:no-auth",
      kSecAttrAccount: account,
      kSecAttrGeneric: account,
      kSecAttrAccessGroup: appGroup,
      kSecMatchLimit: kSecMatchLimitOne,
      kSecReturnData: true,
    ]
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
    return try? JSONDecoder().decode(ShareConfig.self, from: data)
  }
}

/// The queue the app imports, `share-queue/<key>/item.json` beside `file/<name>` (`src/core/share-queue.ts`).
enum ShareQueue {
  static var container: URL? { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) }

  /// Built under a name the importer skips and renamed into place, so an item is there whole or not at all.
  static func write(_ item: SharedItem, workspace: String?) throws -> URL? {
    guard let container else { throw ShareError.storage }
    let files = FileManager.default
    let queue = container.appendingPathComponent("share-queue", isDirectory: true)
    let building = queue.appendingPathComponent(".tmp-\(item.key)", isDirectory: true)
    let done = queue.appendingPathComponent(item.key, isDirectory: true)
    var record: [String: Any] = ["v": 1, "key": item.key, "at": item.at, "source": "ios-share", "kind": item.file == nil ? "text" : "file"]
    record["workspace"] = workspace
    record["content"] = item.content
    record["title"] = item.title
    record["url"] = item.url
    do {
      try files.createDirectory(at: building.appendingPathComponent("file"), withIntermediateDirectories: true)
      if let file = item.file {
        try files.moveItem(at: file.url, to: building.appendingPathComponent("file").appendingPathComponent(file.name))
        record["file"] = ["name": file.name, "mimeType": file.mimeType, "size": file.size] as [String: Any]
      }
      try JSONSerialization.data(withJSONObject: record).write(to: building.appendingPathComponent("item.json"), options: .atomic)
      try files.moveItem(at: building, to: done)
    } catch {
      try? files.removeItem(at: building)
      throw ShareError.storage
    }
    return item.file.map { done.appendingPathComponent("file").appendingPathComponent($0.name) }
  }
}
