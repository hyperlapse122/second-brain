import Foundation
import Security

struct BrainSession: Codable {
  struct Tokens: Codable {
    let accessToken: String
    let refreshToken: String
    let expiresAt: Double
  }

  let origin: String
  let clientId: String
  var tokens: Tokens
}

struct ShareDestination: Decodable {
  let origin: String
  let workspace: String?
}

struct SharedSessionState: Codable {
  let id: UUID
  var session: BrainSession?
  var workspace: String?

  var destination: ShareDestination? {
    session.map { ShareDestination(origin: $0.origin, workspace: workspace) }
  }
}

enum SharedSessionError: Error {
  case storage
  case busy
  case transport
  case invalidClient(String)
}

enum SessionRotation {
  case renewed(BrainSession.Tokens)
  case invalidGrant
  case invalidClient
}

struct SharedSession {
  static let appGroup = Bundle.main.object(forInfoDictionaryKey: "BrainAppGroup") as? String ?? ""

  let lockPath: String
  let read: () throws -> SharedSessionState?
  let write: (SharedSessionState) throws -> Void
  let rotate: (BrainSession, TimeInterval) async throws -> SessionRotation

  static func live() throws -> Self {
    guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
      throw SharedSessionError.storage
    }
    let key = SessionKeychain(key: "session", service: "brain-shared-session", group: appGroup)
    return SharedSession(
      lockPath: container.appendingPathComponent("session.lock").path,
      read: { try key.read(SharedSessionState.self) },
      write: { try key.write($0) },
      rotate: SessionOAuth.rotate
    )
  }

  // Read after opening the lock, including when the caller already saw a session.
  func locked<T>(timeout: TimeInterval = 5, _ operation: (TimeInterval) async throws -> T) async throws -> T {
    // Keep this inode in place so every process locks the same file.
    let descriptor = open(lockPath, O_CREAT | O_RDWR | O_CLOEXEC, S_IRUSR | S_IWUSR)
    guard descriptor >= 0 else { throw SharedSessionError.storage }
    defer { close(descriptor) }
    let deadline = ProcessInfo.processInfo.systemUptime + timeout
    while flock(descriptor, LOCK_EX | LOCK_NB) != 0 {
      guard errno == EWOULDBLOCK || errno == EINTR else { throw SharedSessionError.storage }
      guard ProcessInfo.processInfo.systemUptime < deadline else { throw SharedSessionError.busy }
      try await Task.sleep(nanoseconds: 25_000_000)
    }
    defer { flock(descriptor, LOCK_UN) }
    try Task.checkCancellation()
    return try await operation(deadline)
  }

  func withUploadToken(expectedId: UUID, send: (String) async throws -> Void) async throws {
    try await locked(timeout: 0.2) { _ in
      guard let state = try read(), state.id == expectedId, let session = state.session else { return }
      try await send(session.tokens.accessToken)
    }
  }

  func fresh(marginMs: Double, rejected: String? = nil, expectedId: UUID? = nil) async throws -> SharedSessionState? {
    try await locked { deadline in
      guard var state = try read(), let session = state.session, expectedId == nil || state.id == expectedId else {
        return nil
      }
      if session.tokens.accessToken != rejected && session.tokens.expiresAt - Date().timeIntervalSince1970 * 1000 > marginMs {
        return state
      }
      let remaining = min(3, deadline - ProcessInfo.processInfo.systemUptime)
      guard remaining > 0 else { throw SharedSessionError.busy }
      // Once the server answers, commit even if the caller has been cancelled.
      switch try await rotate(session, remaining) {
      case .renewed(let tokens):
        state.session?.tokens = tokens
        try write(state)
        return state
      case .invalidGrant:
        try write(SharedSessionState(id: state.id, session: nil, workspace: nil))
        return nil
      case .invalidClient:
        try write(SharedSessionState(id: state.id, session: nil, workspace: nil))
        throw SharedSessionError.invalidClient(session.origin)
      }
    }
  }
}

struct SessionKeychain {
  let key: String
  let service: String
  var group: String? = nil

  private var query: [String: Any] {
    let account = Data(key.utf8)
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccount as String: account,
      kSecAttrGeneric as String: account,
      kSecAttrService as String: service,
    ]
    query[kSecAttrAccessGroup as String] = group
    return query
  }

  func read<T: Decodable>(_ type: T.Type) throws -> T? {
    var search = query
    search[kSecMatchLimit as String] = kSecMatchLimitOne
    search[kSecReturnData as String] = true
    var value: CFTypeRef?
    let status = SecItemCopyMatching(search as CFDictionary, &value)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = value as? Data else { throw SharedSessionError.storage }
    return try JSONDecoder().decode(type, from: data)
  }

  func write<T: Encodable>(_ value: T) throws {
    let data = try JSONEncoder().encode(value)
    let changes = [kSecValueData as String: data]
    let status = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
    if status == errSecSuccess { return }
    guard status == errSecItemNotFound else { throw SharedSessionError.storage }
    var attributes = query
    attributes[kSecValueData as String] = data
    attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    guard SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess else { throw SharedSessionError.storage }
  }

  func delete() throws {
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw SharedSessionError.storage }
  }

  // Expo SecureStore's previous access-only entry. Before migration we use it to bind the queue to its server.
  static let legacyDestination = SessionKeychain(key: "shareConfig", service: "share:no-auth", group: SharedSession.appGroup)
}
