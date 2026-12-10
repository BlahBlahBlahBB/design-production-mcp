import Darwin
import Foundation
import Security
import Testing
@testable import DPMRuntimeHostCore

private final class MockKeychainItemAPI: KeychainItemAPI, @unchecked Sendable {
  struct Call: Equatable {
    let operation: KeychainAuditEvent.Operation
    let service: String
    let account: String
  }

  var calls: [Call] = []
  var eventsAtCall: [KeychainAuditEvent.Phase?] = []
  var lastEvent: () -> KeychainAuditEvent.Phase? = { nil }
  var values: [String: Data] = [:]
  var readStatus: OSStatus?
  var insertStatus: OSStatus?

  func call(_ operation: KeychainAuditEvent.Operation, query: CFDictionary) -> (OSStatus, CFTypeRef?) {
    let parameters = query as NSDictionary
    let service = parameters[kSecAttrService] as? String ?? ""
    let account = parameters[kSecAttrAccount] as? String ?? ""
    calls.append(.init(operation: operation, service: service, account: account))
    eventsAtCall.append(lastEvent())
    switch operation {
    case .read:
      if let readStatus { return (readStatus, nil) }
      guard let data = values[service] else { return (errSecItemNotFound, nil) }
      return (errSecSuccess, data as CFData)
    case .insert:
      if let insertStatus { return (insertStatus, nil) }
      guard let data = parameters[kSecValueData] as? Data else { return (errSecParam, nil) }
      guard values[service] == nil else { return (errSecDuplicateItem, nil) }
      values[service] = data
      return (errSecSuccess, nil)
    }
  }
}

private final class AuditRecorder: @unchecked Sendable {
  var events: [KeychainAuditEvent] = []
  var shouldFail: (KeychainAuditEvent) -> Bool = { _ in false }

  func append(_ event: KeychainAuditEvent) throws {
    if shouldFail(event) { throw KeychainAuditFile.Failure.unavailable }
    events.append(event)
  }
}

struct KeychainAuditTests {
  private let syntheticToken = "SYNTHETIC_KEYCHAIN_TEST_ONLY_" + String(repeating: "y", count: 40)

  @Test func qaCandidateUsesDistinctServiceFromQAAndProduction() {
    #expect(HTTPTokenNamespace.qaCandidate.service == "com.dpm.desktop.p2c-qa-candidate.http-mcp")
    #expect(HTTPTokenNamespace.qaCandidate.service != HTTPTokenNamespace.qa.service)
    #expect(HTTPTokenNamespace.qaCandidate.service != HTTPTokenNamespace.production.service)
    #expect(HTTPTokenNamespace.qaCandidate.account == "mcp-access-token-p2c-qa-candidate")
    #expect(HTTPTokenNamespace.qa.account == "mcp-access-token")
    #expect(HTTPTokenNamespace.production.account == "mcp-access-token")
  }

  private func store(namespace: HTTPTokenNamespace, backend: MockKeychainItemAPI, audit: AuditRecorder,
                     runID: UUID = UUID()) -> HTTPAccessTokenStore {
    backend.lastEvent = { audit.events.last?.event }
    let keychain = SystemHTTPAccessTokenKeychain(namespace: namespace, runID: runID, api: backend,
                                                record: audit.append)
    let token = syntheticToken
    return HTTPAccessTokenStore(namespace: namespace, keychain: keychain, generate: { token })
  }

  @Test(arguments: [HTTPTokenNamespace.qa, .qaCandidate, .production])
  func namespaceUsesActualQueryAndCorrelatesEvents(namespace: HTTPTokenNamespace) throws {
    let backend = MockKeychainItemAPI()
    let audit = AuditRecorder()
    let runID = UUID()
    let first = store(namespace: namespace, backend: backend, audit: audit, runID: runID)
    #expect(try first.loadOrCreateToken() == syntheticToken)
    // A new store with the same backend models a restart against a persistent item.
    let restarted = store(namespace: namespace, backend: backend, audit: audit)
    #expect(try restarted.loadOrCreateToken() == syntheticToken)
    #expect(backend.calls.map(\.operation) == [.read, .insert, .read])
    #expect(backend.eventsAtCall == [.begin, .begin, .begin])
    #expect(audit.events.count == 6)

    let pairRunIDs = [runID, runID, try #require(audit.events.last?.runID)]
    #expect(pairRunIDs[2] != runID)
    let expectedStatuses = [errSecItemNotFound, errSecSuccess, errSecSuccess]
    var opIDs = Set<UUID>()
    for (index, call) in backend.calls.enumerated() {
      let begin = try #require(audit.events.dropFirst(index * 2).first)
      let complete = try #require(audit.events.dropFirst(index * 2 + 1).first)
      #expect(call.service == namespace.service)
      #expect(call.account == namespace.account)
      #expect(begin.event == .begin && begin.osStatus == nil)
      #expect(complete.event == .complete && complete.osStatus == expectedStatuses[index])
      #expect(begin.operationID == complete.operationID && opIDs.insert(begin.operationID).inserted)
      #expect(begin.runID == pairRunIDs[index] && complete.runID == begin.runID)
      #expect(begin.pid == getpid() && complete.pid == begin.pid)
      #expect(begin.operation == call.operation && complete.operation == call.operation)
      #expect(begin.target.service == call.service && begin.target.account == call.account)
      #expect(complete.target == begin.target)
    }
  }

  @Test func invalidTargetsAreRejectedBeforeAnyBackendCall() {
    let backend = MockKeychainItemAPI()
    let audit = AuditRecorder()
    let qa = SystemHTTPAccessTokenKeychain(namespace: .qa, runID: UUID(), api: backend, record: audit.append)
    #expect(throws: HTTPAccessTokenStoreError.invalidKeychainTarget) {
      try qa.read(service: HTTPTokenNamespace.production.service, account: HTTPTokenNamespace.qa.account)
    }
    #expect(throws: HTTPAccessTokenStoreError.invalidKeychainTarget) {
      try qa.insert(syntheticToken, service: HTTPTokenNamespace.qa.service, account: syntheticToken)
    }
    #expect(backend.calls.isEmpty)
    #expect(audit.events.isEmpty)
  }

  @Test func qaFailuresDoNotFallBackToProduction() {
    let backend = MockKeychainItemAPI()
    backend.values[HTTPTokenNamespace.production.service] = Data(syntheticToken.utf8)
    backend.readStatus = errSecInteractionNotAllowed
    let audit = AuditRecorder()
    let qa = store(namespace: .qa, backend: backend, audit: audit)
    #expect(throws: HTTPAccessTokenStoreError.keychainReadFailed(errSecInteractionNotAllowed)) {
      try qa.loadOrCreateToken()
    }
    #expect(backend.calls == [.init(operation: .read, service: HTTPTokenNamespace.qa.service,
                                    account: HTTPTokenNamespace.qa.account)])
    #expect(audit.events.map(\.event) == [.begin, .complete])
    #expect(audit.events.last?.osStatus == errSecInteractionNotAllowed)
  }

  @Test func startAuditFailurePreventsBackendDispatch() {
    let backend = MockKeychainItemAPI()
    let audit = AuditRecorder()
    audit.shouldFail = { $0.event == .begin }
    let qa = store(namespace: .qa, backend: backend, audit: audit)
    #expect(throws: HTTPAccessTokenStoreError.auditStartFailed) { try qa.loadOrCreateToken() }
    #expect(backend.calls.isEmpty)
    #expect(audit.events.isEmpty)
  }

  @Test(arguments: [errSecSuccess, errSecDuplicateItem])
  func insertCompletionFailureDoesNotRetry(status: OSStatus) {
    let backend = MockKeychainItemAPI()
    if status != errSecSuccess { backend.insertStatus = status }
    let audit = AuditRecorder()
    audit.shouldFail = { $0.operation == .insert && $0.event == .complete }
    let qa = store(namespace: .qa, backend: backend, audit: audit)
    #expect(throws: HTTPAccessTokenStoreError.auditCompletionFailed) { try qa.loadOrCreateToken() }
    #expect(backend.calls.map(\.operation) == [.read, .insert])
    #expect(audit.events.map(\.event) == [.begin, .complete, .begin])
    #expect((backend.values[HTTPTokenNamespace.qa.service] != nil) == (status == errSecSuccess))
  }

  @Test func duplicateInsertWithCompleteAuditReadsAgainInSameNamespace() throws {
    let backend = MockKeychainItemAPI()
    backend.insertStatus = errSecDuplicateItem
    let audit = AuditRecorder()
    let qa = store(namespace: .qa, backend: backend, audit: audit)
    // Model a competing writer publishing once this attempt discovers the conflict.
    backend.lastEvent = {
      if audit.events.count == 5 {
        backend.values[HTTPTokenNamespace.qa.service] = Data(self.syntheticToken.utf8)
      }
      return audit.events.last?.event
    }
    defer { backend.lastEvent = { nil } }
    #expect(try qa.loadOrCreateToken() == syntheticToken)
    #expect(backend.calls.map(\.operation) == [.read, .insert, .read])
    #expect(backend.calls.allSatisfy { $0.service == HTTPTokenNamespace.qa.service })
    #expect(audit.events.compactMap(\.osStatus) == [errSecItemNotFound, errSecDuplicateItem, errSecSuccess])
  }

  @Test func actualAuditFileProjectsOnlySafeFields() throws {
    let home = try syntheticHome()
    defer { try? FileManager.default.removeItem(at: home) }
    let runID = UUID()
    let descriptor = try KeychainAuditFile.openDomainDirectory(home: home.path, namespace: .qa)
    defer { close(descriptor) }
    let file = try KeychainAuditFile(directory: descriptor, runID: runID)
    let backend = MockKeychainItemAPI()
    let keychain = SystemHTTPAccessTokenKeychain(namespace: .qa, runID: runID, api: backend, record: file.append)
    try keychain.insert(syntheticToken, service: HTTPTokenNamespace.qa.service, account: HTTPTokenNamespace.qa.account)
    #expect(try keychain.read(service: HTTPTokenNamespace.qa.service, account: HTTPTokenNamespace.qa.account) == syntheticToken)
    let output = home.appendingPathComponent("Library/Logs/\(HTTPTokenNamespace.qa.service).keychain-audit")
      .appendingPathComponent(runID.uuidString.lowercased() + ".jsonl")
    let bytes = try Data(contentsOf: output)
    #expect(!String(decoding: bytes, as: UTF8.self).contains(syntheticToken))
    let lines = bytes.split(separator: 0x0a)
    #expect(lines.count == 4)
    for line in lines {
      let row = try #require(try JSONSerialization.jsonObject(with: Data(line)) as? [String: Any])
      let allowed: Set<String> = ["version", "runID", "operationID", "pid", "operation", "target", "event"]
      #expect(Set(row.keys) == (row["event"] as? String == "complete" ? allowed.union(["osStatus"]) : allowed))
      #expect(Set((row["target"] as? [String: String] ?? [:]).keys) == ["service", "account"])
      #expect(row["runID"] as? String == runID.uuidString.lowercased())
    }
    let attrs = try FileManager.default.attributesOfItem(atPath: output.path)
    #expect((attrs[.posixPermissions] as? NSNumber)?.intValue == 0o600)
    #expect(throws: KeychainAuditFile.Failure.self) {
      try KeychainAuditFile(directory: descriptor, runID: runID)
    }
  }

  @Test func domainAuditPathRejectsSymlinkAndSharedPermissions() throws {
    let home = try syntheticHome()
    defer { try? FileManager.default.removeItem(at: home) }
    let logs = home.appendingPathComponent("Library/Logs")
    let prod = logs.appendingPathComponent(HTTPTokenNamespace.production.service + ".keychain-audit")
    let qa = logs.appendingPathComponent(HTTPTokenNamespace.qa.service + ".keychain-audit")
    let descriptor = try KeychainAuditFile.openDomainDirectory(home: home.path, namespace: .production)
    close(descriptor)
    try FileManager.default.createSymbolicLink(at: qa, withDestinationURL: prod)
    #expect(throws: KeychainAuditFile.Failure.self) {
      try KeychainAuditFile.openDomainDirectory(home: home.path, namespace: .qa)
    }
    #expect(try FileManager.default.contentsOfDirectory(atPath: prod.path).isEmpty)
    try FileManager.default.removeItem(at: qa)
    try FileManager.default.createDirectory(at: qa, withIntermediateDirectories: false)
    #expect(chmod(qa.path, 0o755) == 0)
    #expect(throws: KeychainAuditFile.Failure.self) {
      try KeychainAuditFile.openDomainDirectory(home: home.path, namespace: .qa)
    }
  }

  private func syntheticHome() throws -> URL {
    let home = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
      .appendingPathComponent("dpm-keychain-audit-test-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: home.appendingPathComponent("Library"),
                                            withIntermediateDirectories: true,
                                            attributes: [.posixPermissions: 0o700])
    return home
  }
}
