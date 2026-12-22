import ExpoModulesCore
import UIKit

public class BrainSharedSessionModule: Module {
  // The old session is private to the app. Only this module can migrate it.
  private let legacySession = SessionKeychain(key: "session", service: "app:no-auth")

  public func definition() -> ModuleDefinition {
    Name("BrainSharedSession")

    AsyncFunction("current") { (workspace: String?, promise: Promise) in
      self.respond(promise) {
        let store = try SharedSession.live()
        let state = try await self.load(store, workspace: workspace)
        return try self.encode(state.session)
      }
    }

    AsyncFunction("fresh") { (marginMs: Double, rejected: String?, workspace: String?, promise: Promise) in
      self.respond(promise) {
        let store = try SharedSession.live()
        let state = try await self.load(store, workspace: workspace)
        return try await Self.withBackgroundTime {
          do {
            let fresh = try await store.fresh(marginMs: marginMs, rejected: rejected, expectedId: state.id)
            return try self.encode(fresh?.session)
          } catch SharedSessionError.invalidClient(let origin) {
            return String(decoding: try JSONEncoder().encode(["invalidClientOrigin": origin]), as: UTF8.self)
          }
        }
      }
    }

    AsyncFunction("signIn") { (json: String, workspace: String?, promise: Promise) in
      self.respond(promise) {
        try await Self.withBackgroundTime {
          let store = try SharedSession.live()
          let session = try JSONDecoder().decode(BrainSession.self, from: Data(json.utf8))
          try await store.locked { _ in
            try store.write(SharedSessionState(id: UUID(), session: session, workspace: workspace))
            self.cleanLegacy()
          }
        }
        return nil
      }
    }

    AsyncFunction("signOut") { (promise: Promise) in
      self.respond(promise) {
        try await Self.withBackgroundTime {
          let store = try SharedSession.live()
          return try await store.locked { _ in
            let current = try store.read()
            let session = try current == nil ? self.legacySession.read(BrainSession.self) : current?.session
            // An empty entry prevents a stale legacy entry from restoring a signed-out session.
            try store.write(SharedSessionState(id: UUID(), session: nil, workspace: nil))
            self.cleanLegacy()
            return try self.encode(session)
          }
        }
      }
    }

    AsyncFunction("setWorkspace") { (workspace: String?, promise: Promise) in
      self.respond(promise) {
        try await Self.withBackgroundTime {
          let store = try SharedSession.live()
          try await store.locked { _ in
            guard var state = try store.read(), state.session != nil, state.workspace != workspace else { return }
            state.workspace = workspace
            try store.write(state)
          }
        }
        return nil
      }
    }
  }

  private func respond(_ promise: Promise, _ work: @escaping () async throws -> Any?) {
    Task {
      do {
        promise.resolve(try await work())
      } catch {
        // Even unexpected Foundation or decoding errors should never carry OAuth credentials to JS logs.
        promise.reject("ERR_SHARED_SESSION", "Could not access or refresh the shared session")
      }
    }
  }

  private func load(_ store: SharedSession, workspace: String?) async throws -> SharedSessionState {
    if let state = try store.read() { return state }
    return try await Self.withBackgroundTime {
      try await store.locked { _ in
        if let state = try store.read() { return state }
        let session = try self.legacySession.read(BrainSession.self)
        let state = SharedSessionState(id: UUID(), session: session, workspace: workspace)
        try store.write(state)
        self.cleanLegacy()
        return state
      }
    }
  }

  private func cleanLegacy() {
    try? legacySession.delete()
    try? SessionKeychain.legacyDestination.delete()
  }

  private func encode(_ session: BrainSession?) throws -> String? {
    try session.map { String(decoding: try JSONEncoder().encode($0), as: UTF8.self) }
  }

  @MainActor
  private static func withBackgroundTime<T>(_ operation: @escaping () async throws -> T) async throws -> T {
    let task = Task { try await operation() }
    let assertion = UIApplication.shared.beginBackgroundTask(withName: "Second Brain session") { task.cancel() }
    defer {
      if assertion != .invalid { UIApplication.shared.endBackgroundTask(assertion) }
    }
    return try await task.value
  }
}
