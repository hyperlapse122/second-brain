import Foundation

enum SessionOAuth {
  private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
      newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
      completionHandler(nil)
    }
  }

  private struct Reply: Decodable {
    let access_token: String?
    let refresh_token: String?
    let expires_in: Double?
    let error: String?
  }

  // The app signs in only to a Second Brain server, whose token route is fixed.
  static func rotate(_ session: BrainSession, timeout: TimeInterval) async throws -> SessionRotation {
    guard let endpoint = URL(string: session.origin + "/api/auth/oauth2/token") else { throw SharedSessionError.transport }
    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    let fields = [
      ("grant_type", "refresh_token"), ("client_id", session.clientId),
      ("refresh_token", session.tokens.refreshToken), ("resource", session.origin + "/mcp"),
    ]
    request.httpBody = Data(fields.map { "\(formValue($0.0))=\(formValue($0.1))" }.joined(separator: "&").utf8)

    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = timeout
    configuration.timeoutIntervalForResource = timeout
    let client = URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    defer { client.invalidateAndCancel() }
    let (data, response) = try await client.data(for: request)
    let status = (response as? HTTPURLResponse)?.statusCode
    guard let reply = try? JSONDecoder().decode(Reply.self, from: data) else { throw SharedSessionError.transport }
    if status == 400 || status == 401 {
      if reply.error == "invalid_grant" { return .invalidGrant }
      if reply.error == "invalid_client" { return .invalidClient }
    }
    guard status == 200, let accessToken = reply.access_token, !accessToken.isEmpty else { throw SharedSessionError.transport }
    return .renewed(BrainSession.Tokens(
      accessToken: accessToken,
      refreshToken: reply.refresh_token ?? session.tokens.refreshToken,
      expiresAt: (Date().timeIntervalSince1970 + (reply.expires_in ?? 3600)) * 1000
    ))
  }

  private static func formValue(_ value: String) -> String {
    let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
    return value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
  }
}
