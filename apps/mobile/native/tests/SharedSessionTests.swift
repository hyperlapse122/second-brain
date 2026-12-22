import Foundation

@main
enum SharedSessionTests {
  private static let fresh = BrainSession.Tokens(
    accessToken: "new-access", refreshToken: "new-refresh", expiresAt: Date.distantFuture.timeIntervalSince1970 * 1000
  )

  static func main() async throws {
    if CommandLine.arguments.count == 3 {
      try await worker(URL(fileURLWithPath: CommandLine.arguments[1]), second: CommandLine.arguments[2] == "second")
      return
    }
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    try await concurrentRotation(directory)
    try await failedRotation(directory)
    try await sessionReplacement(directory)
    try await logoutDuringUpload(directory)
    print("Shared session tests passed")
  }

  private static func concurrentRotation(_ directory: URL) async throws {
    let store = makeStore(directory) { _, _ in fatalError("Parent must not rotate") }
    try store.write(expired())
    let first = try launchWorker(directory, second: false)
    defer { if first.isRunning { first.terminate() } }
    try await waitForFile(directory.appendingPathComponent("entered"))

    let second = try launchWorker(directory, second: true)
    defer { if second.isRunning { second.terminate() } }
    first.waitUntilExit()
    second.waitUntilExit()
    precondition(first.terminationStatus == 0 && second.terminationStatus == 0, "Both processes must get the new token")
    let saved = try store.read()
    precondition(saved?.session?.tokens.refreshToken == fresh.refreshToken, "The rotated refresh token must be durable")
  }

  private static func failedRotation(_ directory: URL) async throws {
    let offline = makeStore(directory) { _, _ in throw URLError(.notConnectedToInternet) }
    let initial = expired()
    try offline.write(initial)
    do {
      _ = try await offline.fresh(marginMs: 30_000)
      fatalError("An offline refresh should be retried")
    } catch let error as URLError {
      precondition(error.code == .notConnectedToInternet)
    }
    let saved = try offline.read()
    precondition(saved?.session?.tokens.refreshToken == initial.session?.tokens.refreshToken, "Offline must preserve the session")

    let refused = makeStore(directory) { _, _ in .invalidGrant }
    let result = try await refused.fresh(marginMs: 30_000)
    let signedOut = try refused.read()
    precondition(result == nil && signedOut?.session == nil, "Server refusal must clear the shared session")
  }

  private static func logoutDuringUpload(_ directory: URL) async throws {
    let store = makeStore(directory) { _, _ in fatalError("Upload must not rotate") }
    let state = expired()
    try store.write(state)
    var sent = false
    try await store.withUploadToken(expectedId: state.id) { _ in
      do {
        try await store.locked(timeout: 0) { _ in fatalError("Logout overtook an active upload") }
      } catch SharedSessionError.busy {}
      sent = true
    }
    precondition(sent)
    try await store.locked { _ in
      try store.write(SharedSessionState(id: UUID(), session: nil, workspace: nil))
    }
    try await store.withUploadToken(expectedId: state.id) { _ in fatalError("Sent after logout") }
    try store.write(expired())
    try await store.withUploadToken(expectedId: state.id) { _ in fatalError("Sent under a new login") }
  }

  private static func sessionReplacement(_ directory: URL) async throws {
    let store = makeStore(directory) { _, _ in fatalError("A stale extension must not rotate a replacement session") }
    let before = expired()
    try store.write(expired())
    let result = try await store.fresh(marginMs: 30_000, expectedId: before.id)
    precondition(result == nil, "An old share must not use a new sign-in")
  }

  private static func waitForFile(_ file: URL) async throws {
    let limit = ProcessInfo.processInfo.systemUptime + 2
    while !FileManager.default.fileExists(atPath: file.path) {
      precondition(ProcessInfo.processInfo.systemUptime < limit, "Timed out waiting for \(file.lastPathComponent)")
      try await Task.sleep(nanoseconds: 10_000_000)
    }
  }

  private static func launchWorker(_ directory: URL, second: Bool) throws -> Process {
    let child = Process()
    child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
    child.arguments = [directory.path, second ? "second" : "first"]
    try child.run()
    return child
  }

  private static func worker(_ directory: URL, second: Bool) async throws {
    let store = makeStore(directory) { session, _ in
      precondition(session.tokens.refreshToken == "old-refresh", "Both workers used the same refresh token")
      let entered = directory.appendingPathComponent("entered")
      precondition(!FileManager.default.fileExists(atPath: entered.path), "Refresh happened twice")
      FileManager.default.createFile(atPath: entered.path, contents: nil)
      try await waitForFile(directory.appendingPathComponent("contended"))
      return .renewed(fresh)
    }
    if second {
      do {
        try await store.locked(timeout: 0) { _ in fatalError("Only one process may hold the lock") }
      } catch SharedSessionError.busy {
        FileManager.default.createFile(atPath: directory.appendingPathComponent("contended").path, contents: nil)
      }
    }
    let state = try await store.fresh(marginMs: 30_000, rejected: "old-access")
    precondition(state?.session?.tokens.accessToken == fresh.accessToken, "Expected both workers to use the new access token")
  }

  private static func makeStore(
    _ directory: URL, rotate: @escaping (BrainSession, TimeInterval) async throws -> SessionRotation
  ) -> SharedSession {
    let file = directory.appendingPathComponent("state.json")
    return SharedSession(
      lockPath: directory.appendingPathComponent("session.lock").path,
      read: { try JSONDecoder().decode(SharedSessionState.self, from: Data(contentsOf: file)) },
      write: { try JSONEncoder().encode($0).write(to: file, options: .atomic) },
      rotate: rotate
    )
  }

  private static func expired() -> SharedSessionState {
    let tokens = BrainSession.Tokens(accessToken: "old-access", refreshToken: "old-refresh", expiresAt: 0)
    let session = BrainSession(origin: "https://example.test", clientId: "test-client", tokens: tokens)
    return SharedSessionState(id: UUID(), session: session, workspace: "inbox")
  }
}
