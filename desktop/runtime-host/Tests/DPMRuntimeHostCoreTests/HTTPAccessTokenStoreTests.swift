import Foundation
import Testing
@testable import DPMRuntimeHostCore

private final class MemoryTokenKeychain: HTTPAccessTokenKeychain, @unchecked Sendable {
  private let lock = NSLock()
  private var values: [String: String] = [:]
  var readFailure: HTTPAccessTokenStoreError?
  var writeFailure: HTTPAccessTokenStoreError?
  private(set) var writes = 0

  func read(service: String, account: String) throws -> String? {
    lock.lock(); defer { lock.unlock() }
    if let readFailure { throw readFailure }
    return values["\(service)|\(account)"]
  }

  func insert(_ value: String, service: String, account: String) throws {
    lock.lock(); defer { lock.unlock() }
    writes += 1
    if let writeFailure { throw writeFailure }
    let key = "\(service)|\(account)"
    guard values[key] == nil else { throw HTTPAccessTokenStoreError.keychainWriteFailed(-25299) }
    values[key] = value
  }
}

struct HTTPAccessTokenStoreTests {
  @Test func firstReadGeneratesAndStoresThenReusesToken() throws {
    let keychain = MemoryTokenKeychain()
    let store = HTTPAccessTokenStore(namespace: .qa, keychain: keychain, generate: { "A" + String(repeating: "b", count: 63) })
    let first = try store.loadOrCreateToken()
    let second = try store.loadOrCreateToken()
    #expect(first.count == 64)
    #expect(second == first)
    #expect(keychain.writes == 1)
  }

  @Test func aNewStoreAfterAppRestartReusesKeychainValue() throws {
    let keychain = MemoryTokenKeychain()
    let firstStore = HTTPAccessTokenStore(namespace: .qa, keychain: keychain, generate: { String(repeating: "q", count: 64) })
    let saved = try firstStore.loadOrCreateToken()
    let restartedStore = HTTPAccessTokenStore(namespace: .qa, keychain: keychain,
      generate: { Issue.record("restart must not generate a replacement token"); return String(repeating: "x", count: 64) })
    #expect(try restartedStore.loadOrCreateToken() == saved)
    #expect(keychain.writes == 1)
  }

  @Test func keychainReadFailureNeverAttemptsToOverwrite() throws {
    let keychain = MemoryTokenKeychain()
    keychain.readFailure = .keychainReadFailed(-25300)
    let store = HTTPAccessTokenStore(namespace: .qa, keychain: keychain,
      generate: { Issue.record("read failure must not generate a token"); return String(repeating: "x", count: 64) })
    #expect(throws: HTTPAccessTokenStoreError.keychainReadFailed(-25300)) { try store.loadOrCreateToken() }
    #expect(keychain.writes == 0)
  }

  @Test func keychainWriteFailureDoesNotReturnGeneratedToken() throws {
    let keychain = MemoryTokenKeychain()
    keychain.writeFailure = .keychainWriteFailed(-25291)
    let store = HTTPAccessTokenStore(namespace: .qa, keychain: keychain, generate: { String(repeating: "z", count: 64) })
    #expect(throws: HTTPAccessTokenStoreError.keychainWriteFailed(-25291)) { try store.loadOrCreateToken() }
    #expect(keychain.writes == 1)
  }

  @Test func qaAndProductionUseIndependentKeychainNamespaces() throws {
    let keychain = MemoryTokenKeychain()
    let qa = HTTPAccessTokenStore(namespace: .qa, keychain: keychain, generate: { String(repeating: "a", count: 64) })
    let production = HTTPAccessTokenStore(namespace: .production, keychain: keychain, generate: { String(repeating: "p", count: 64) })
    #expect(try qa.loadOrCreateToken() != production.loadOrCreateToken())
    #expect(keychain.writes == 2)
  }

  @Test func qaConnectionIdentityIsFixedIPv4Loopback() {
    #expect(HTTPMCPConnectionIdentity.qaPort == 43_127)
    #expect(HTTPMCPConnectionIdentity.qaURL.absoluteString == "http://127.0.0.1:43127/mcp")
    #expect(HTTPMCPConnectionIdentity.host == "127.0.0.1")
  }
}
