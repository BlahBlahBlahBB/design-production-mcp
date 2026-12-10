#if !DPM_PRODUCT_BUILD
import Foundation
import Security

public enum HTTPTokenNamespace: Sendable {
  case qa
  case qaCandidate
  case qaD0
  case planBQA
  case production

  var account: String {
    switch self {
    case .qaCandidate: "mcp-access-token-p2c-qa-candidate"
    case .qaD0: "mcp-access-token-p2d0-qa-candidate"
    case .planBQA: "mcp-access-token-plan-b-qa"
    case .qa, .production: "mcp-access-token"
    }
  }

  var service: String {
    switch self {
    case .qa: "com.dpm.desktop.qa.http-mcp"
    case .qaCandidate: "com.dpm.desktop.p2c-qa-candidate.http-mcp"
    case .qaD0: "com.dpm.desktop.p2d0-qa-candidate.http-mcp"
    case .planBQA: "com.dpm.desktop.plan-b-qa.http-mcp"
    case .production: "com.dpm.desktop.http-mcp"
    }
  }
}

public enum HTTPAccessTokenStoreError: Error, Equatable, LocalizedError {
  case keychainReadFailed(Int32)
  case keychainWriteFailed(Int32)
  case invalidKeychainTarget
  case auditStartFailed
  case auditCompletionFailed
  case invalidStoredToken
  case invalidGeneratedToken

  public var errorDescription: String? {
    switch self {
    case .keychainReadFailed(let status): "The MCP access token could not be read from macOS Keychain (status \(status))."
    case .keychainWriteFailed(let status): "The MCP access token could not be saved to macOS Keychain (status \(status))."
    case .invalidKeychainTarget: "The MCP Keychain target does not match the current application domain."
    case .auditStartFailed: "The MCP Keychain access was blocked because its audit could not start."
    case .auditCompletionFailed: "MCP Keychain access ran, but its audit is incomplete."
    case .invalidStoredToken: "The saved MCP access token is invalid; it was not replaced."
    case .invalidGeneratedToken: "A valid secure MCP access token could not be generated."
    }
  }
}

public protocol HTTPAccessTokenKeychain: Sendable {
  func read(service: String, account: String) throws -> String?
  func insert(_ value: String, service: String, account: String) throws
}

protocol KeychainItemAPI: Sendable {
  func call(_ operation: KeychainAuditEvent.Operation, query: CFDictionary) -> (OSStatus, CFTypeRef?)
}

private struct SystemKeychainItemAPI: KeychainItemAPI {
  func call(_ operation: KeychainAuditEvent.Operation, query: CFDictionary) -> (OSStatus, CFTypeRef?) {
    switch operation {
    case .read:
      var result: CFTypeRef?
      let status = SecItemCopyMatching(query, &result)
      return (status, result)
    case .insert:
      return (SecItemAdd(query, nil), nil)
    }
  }
}

struct SystemHTTPAccessTokenKeychain: HTTPAccessTokenKeychain {
  let namespace: HTTPTokenNamespace
  let runID: UUID
  let api: any KeychainItemAPI
  let record: @Sendable (KeychainAuditEvent) throws -> Void

  private func perform(_ operation: KeychainAuditEvent.Operation,
                       attributes: [String: Any]) throws -> (OSStatus, CFTypeRef?) {
    let query = attributes as CFDictionary
    let parameters = query as NSDictionary
    guard let service = parameters[kSecAttrService] as? String, service == namespace.service,
          let account = parameters[kSecAttrAccount] as? String, account == namespace.account else {
      throw HTTPAccessTokenStoreError.invalidKeychainTarget
    }

    let target = KeychainAuditEvent.Target(service: service, account: account)
    let operationID = UUID()
    let pid = getpid()
    do {
      try record(.init(runID: runID, operationID: operationID, pid: pid, operation: operation,
                       target: target, event: .begin, osStatus: nil))
    } catch {
      throw HTTPAccessTokenStoreError.auditStartFailed
    }
    let result = api.call(operation, query: query)
    do {
      try record(.init(runID: runID, operationID: operationID, pid: pid, operation: operation,
                       target: target, event: .complete, osStatus: result.0))
    } catch {
      // The API has returned. Suppress both normal output and any duplicate-item retry.
      throw HTTPAccessTokenStoreError.auditCompletionFailed
    }
    return result
  }

  func read(service: String, account: String) throws -> String? {
    let (status, result) = try perform(.read, attributes: [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ])
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess else { throw HTTPAccessTokenStoreError.keychainReadFailed(status) }
    guard let data = result as? Data, let token = String(data: data, encoding: .utf8) else {
      throw HTTPAccessTokenStoreError.invalidStoredToken
    }
    return token
  }

  func insert(_ value: String, service: String, account: String) throws {
    let (status, _) = try perform(.insert, attributes: [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecValueData as String: Data(value.utf8),
    ])
    guard status == errSecSuccess else { throw HTTPAccessTokenStoreError.keychainWriteFailed(status) }
  }
}

/// Reads or creates one persistent MCP bearer token in a namespace-specific Keychain item.
/// It never updates an existing item and never returns a generated token unless Keychain stored it.
public struct HTTPAccessTokenStore: Sendable {
  private let namespace: HTTPTokenNamespace
  private let makeKeychain: @Sendable (UUID) throws -> any HTTPAccessTokenKeychain
  private let generate: @Sendable () throws -> String

  public init(namespace: HTTPTokenNamespace) {
    self.namespace = namespace
    self.generate = { try TokenGenerator.generate() }
    self.makeKeychain = { runID in
      let audit: KeychainAuditFile
      do { audit = try KeychainAuditFile(namespace: namespace, runID: runID) }
      catch { throw HTTPAccessTokenStoreError.auditStartFailed }
      return SystemHTTPAccessTokenKeychain(namespace: namespace, runID: runID,
                                           api: SystemKeychainItemAPI(), record: audit.append)
    }
  }

  public init(namespace: HTTPTokenNamespace, keychain: any HTTPAccessTokenKeychain,
              generate: @escaping @Sendable () throws -> String = { try TokenGenerator.generate() }) {
    self.namespace = namespace
    self.makeKeychain = { _ in keychain }
    self.generate = generate
  }

  public func loadOrCreateToken(runID: UUID = UUID()) throws -> String {
    let keychain = try makeKeychain(runID)
    let account = namespace.account
    if let stored = try keychain.read(service: namespace.service, account: account) {
      guard stored.utf8.count >= 32 else { throw HTTPAccessTokenStoreError.invalidStoredToken }
      return stored
    }

    let token = try generate()
    guard token.utf8.count >= 32 else { throw HTTPAccessTokenStoreError.invalidGeneratedToken }
    do {
      try keychain.insert(token, service: namespace.service, account: account)
      return token
    } catch HTTPAccessTokenStoreError.keychainWriteFailed(errSecDuplicateItem) {
      // Another app instance won the first-write race. Re-read; never replace its value.
      guard let stored = try keychain.read(service: namespace.service, account: account), stored.utf8.count >= 32 else {
        throw HTTPAccessTokenStoreError.invalidStoredToken
      }
      return stored
    }
  }
}
#endif
