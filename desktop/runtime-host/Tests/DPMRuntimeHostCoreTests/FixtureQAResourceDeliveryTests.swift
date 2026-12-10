import Foundation
import Darwin
import Testing
@testable import DPMRuntimeHostCore

private func validateQAResources(_ fixture: URL) throws -> (node: URL, sha256: String) {
  let environment = ProcessInfo.processInfo.environment
  guard let path = environment["DPM_QA_NODE_PATH"], path.hasPrefix("/"),
        let nodeSHA256 = environment["DPM_QA_NODE_SHA256"] else {
    throw NSError(domain: "DPMRuntimeHostCoreTests", code: 1,
      userInfo: [NSLocalizedDescriptionKey: "Set DPM_QA_NODE_PATH and DPM_QA_NODE_SHA256 from a local QA config before running Node integration tests."])
  }
  let node = URL(fileURLWithPath: path)
  try FixtureQAResources(node: node, fixture: fixture, nodeSHA256: nodeSHA256,
    fixtureSHA256: FixtureQAResources.fixtureSHA256).validate()
  return (node, nodeSHA256)
}
private func managerTrace(_ manager: FixtureSessionManager) async -> FixtureProcessSession.Observation {
  await withCheckedContinuation { c in Task { await manager.observeSession { c.resume(returning: $0) } } }
}

@Test func bundledFixtureIsDeterministicallyLocatedAndValid() throws {
  let url = try FixtureQAResources.bundledFixtureURL()
  print("C2_BUNDLE_FIXTURE", url.path)
  #expect(url.pathExtension == "mjs")
  #expect(url.lastPathComponent == "control-protocol-fixture.mjs")
  _ = try validateQAResources(url)
}

@Test(.timeLimit(.minutes(1))) func managerLaunchesBundledFixtureWithExplicitExternalNode() async throws {
  let fixture = try FixtureQAResources.bundledFixtureURL()
  let (node, _) = try validateQAResources(fixture)
  let manager = FixtureSessionManager(node: node, fixture: fixture, timeout: 2)
  _ = await manager.start()
  var trace = await managerTrace(manager)
  let deadline = Date().addingTimeInterval(4)
  while trace.status != .ready && Date() < deadline { try? await Task.sleep(for: .milliseconds(10)); trace = await managerTrace(manager) }
  print("C2_B_READY", trace)
  #expect(trace.ready && trace.running && trace.processCreationCount == 1)
  let result = await manager.stop()
  guard case let .verified(_, _, code)? = result else { Issue.record("bundle fixture failed verified close"); return }
  #expect(code == 0)
  trace = await managerTrace(manager)
  print("C2_B_STOP", trace)
  #expect(trace.exited && trace.stdoutEOF && trace.stderrEOF && trace.exitCode == 0)
}

@Test func missingOrChangedBundleFixtureFailsBeforeLaunch() throws {
  let (node, nodeSHA256) = try validateQAResources(FixtureQAResources.bundledFixtureURL())
  let temporary = FileManager.default.temporaryDirectory
    .appendingPathComponent("dpm-qa-fixture-\(UUID().uuidString).mjs")
  let missing = temporary.appendingPathComponent("missing.mjs")
  let resources = FixtureQAResources(node: node, fixture: missing,
    nodeSHA256: nodeSHA256,
    fixtureSHA256: FixtureQAResources.fixtureSHA256)
  #expect(throws: FixtureQAResources.ValidationError.unavailable) { try resources.validate() }
  try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: temporary) }
  let changedFixture = temporary.appendingPathComponent("changed.mjs")
  try Data("not the packaged fixture".utf8).write(to: changedFixture)
  let changed = FixtureQAResources(node: node, fixture: changedFixture,
    nodeSHA256: nodeSHA256,
    fixtureSHA256: FixtureQAResources.fixtureSHA256)
  #expect(throws: FixtureQAResources.ValidationError.digestMismatch) { try changed.validate() }
}

@Test(.timeLimit(.minutes(1))) func realQAHTTPFixtureReportsFixedPortConflict() async throws {
  guard let nodePath = ProcessInfo.processInfo.environment["DPM_QA_NODE_PATH"],
        let modules = ProcessInfo.processInfo.environment["DPM_QA_MCP_NODE_MODULES"] else {
    throw NSError(domain: "DPMRuntimeHostCoreTests", code: 3,
      userInfo: [NSLocalizedDescriptionKey: "Set the explicit QA Node and MCP SDK paths before running HTTP fixture tests."])
  }
  let fixture = try FixtureQAResources.bundledHTTPFixtureURL()
  let listener = socket(AF_INET, SOCK_STREAM, 0)
  #expect(listener >= 0)
  guard listener >= 0 else { return }
  defer { close(listener) }
  var address = sockaddr_in()
  address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
  address.sin_family = sa_family_t(AF_INET)
  address.sin_port = in_port_t(HTTPMCPConnectionIdentity.qaPort).bigEndian
  address.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
  let bound = withUnsafePointer(to: &address) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      bind(listener, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
    }
  }
  #expect(bound == 0, "Fixed QA HTTP port is already occupied; leave the owning process untouched.")
  guard bound == 0 else { return }
  #expect(listen(listener, 1) == 0)
  let manager = FixtureSessionManager(node: URL(fileURLWithPath: nodePath), fixture: fixture, timeout: 2,
    testEnvironment: [
      "DPM_MCP_ACCESS_TOKEN": String(repeating: "q", count: 64),
      "DPM_MCP_HTTP_PORT": String(HTTPMCPConnectionIdentity.qaPort),
      "DPM_QA_MCP_NODE_MODULES": modules,
    ])
  _ = await manager.start()
  let deadline = Date().addingTimeInterval(8)
  while Date() < deadline, await manager.currentState().terminal == nil {
    try await Task.sleep(for: .milliseconds(20))
  }
  let evidence = await manager.currentProcessEvidence()
  print("HTTP_QA_PORT_CONFLICT_EXITED=\(evidence?.exited == true) DETECTED=\(evidence?.portConflictDetected == true) EXIT=\(evidence?.exitCode.map(String.init) ?? "none")")
  #expect(evidence?.exited == true)
  #expect(evidence?.portConflictDetected == true)
}
