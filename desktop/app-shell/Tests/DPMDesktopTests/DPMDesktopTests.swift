import Foundation
import Testing
import Foundation
@testable import DPMDesktop
import DPMRuntimeHostCore

private func explicitQANode() throws -> (url: URL, sha256: String) {
  let environment = ProcessInfo.processInfo.environment
  guard let path = environment["DPM_QA_NODE_PATH"], path.hasPrefix("/"),
        let sha256 = environment["DPM_QA_NODE_SHA256"] else {
    throw NSError(domain: "DPMDesktopTests", code: 1,
      userInfo: [NSLocalizedDescriptionKey: "Set DPM_QA_NODE_PATH and DPM_QA_NODE_SHA256 from a local QA config before running Node integration tests."])
  }
  return (URL(fileURLWithPath: path), sha256)
}

struct DPMDesktopTests {
  @Test @MainActor func activationCodeCannotCreateLicenseState() {
    let state = DPMAppState(settings: Localizer())
    let previewStateBeforeAttempt = state.previewUnlocked
    #expect(!state.activate())
    #expect(state.previewUnlocked == previewStateBeforeAttempt)
  }
  @Test func activationGeometryKeepsFourPlusFourGroups() {
    #expect(ActivationGeometry.fieldXs.count == 8)
    #expect(ActivationGeometry.fieldXs[3] + ActivationGeometry.fieldWidth < ActivationGeometry.fieldXs[4])
  }
  @Test func normalizationAcceptsOnlyEightUppercaseAlphanumerics() { #expect(ActivationInputModel.normalize("abcd1234") == "ABCD1234"); #expect(ActivationInputModel.normalize("abcd-1234") == "ABCD1234"); #expect(ActivationInputModel.normalize("ab!cd 12-34") == "ABCD1234") }
  @Test func pasteDistributesTheFullCode() { var model = ActivationInputModel(); model.paste("abcd-1234"); #expect(model.characters == ["A", "B", "C", "D", "1", "2", "3", "4"]) }
  @Test func boundaryBackspaceClearsThePreviousField() { var model = ActivationInputModel(characters: ["A", "B", "", "", "", "", "", ""]); #expect(model.backspace(at: 2) == 1); #expect(model.characters[1].isEmpty) }
  @Test func fixtureResourceInspectionVerifiesPackagedFixture() throws {
    let url = try FixtureQAResources.bundledFixtureURL()
    #expect(FixtureResourceInspection.result(for: url).hasPrefix("OK · bundled fixture SHA256 verified ·"))
  }
  @Test func missingFixtureResourceReportsErrorWithoutProcessControl() {
    #expect(FixtureResourceInspection.result(for: nil) == "ERROR · bundled fixture unavailable")
    let missing = FileManager.default.temporaryDirectory
      .appendingPathComponent("dpm-missing-fixture-\(UUID().uuidString).mjs")
    #expect(FixtureResourceInspection.result(for: missing) == "ERROR · bundled fixture unreadable")
  }
  @Test func qaStartRequiresValidatedExplicitNodeAndFixture() throws {
    let (node, nodeSHA256) = try explicitQANode()
    let fixture = try FixtureQAResources.bundledFixtureURL()
    let valid = FixtureQAConfiguration(nodePath: node.path,
      nodeSHA256: nodeSHA256,
      fixtureURL: fixture)
    try valid.validatedResources().validate()
    #expect(DPMAppState.startIsAllowed(resourcesValidated: true, attempted: false, operationInProgress: false, terminal: nil))
    #expect(!DPMAppState.startIsAllowed(resourcesValidated: false, attempted: false, operationInProgress: false, terminal: nil))
    #expect(!DPMAppState.startIsAllowed(resourcesValidated: true, attempted: true, operationInProgress: false, terminal: nil))
    #expect(!DPMAppState.startIsAllowed(resourcesValidated: true, attempted: false, operationInProgress: true, terminal: nil))
    #expect(!DPMAppState.startIsAllowed(resourcesValidated: true, attempted: false, operationInProgress: false,
      terminal: .verified(generation: 1, instanceId: "done", exitCode: 0)))

    let missingNode = FixtureQAConfiguration(nodePath: nil, nodeSHA256: nil, fixtureURL: fixture)
    #expect(throws: DPMRuntimeHostCore.FixtureQAResources.ValidationError.unavailable) {
      try missingNode.validatedResources()
    }
    let wrongHash = FixtureQAConfiguration(nodePath: node.path, nodeSHA256: String(repeating: "0", count: 64), fixtureURL: fixture)
    #expect(throws: DPMRuntimeHostCore.FixtureQAResources.ValidationError.digestMismatch) {
      try wrongHash.validatedResources()
    }
  }
  @Test func appQuitPolicyUsesTerminalProofInsteadOfOrdinaryStatus() {
    #expect(DPMAppQuitPolicy.decision(for: nil) == .allow)
    #expect(DPMAppQuitPolicy.decision(for: .verified(generation: 1, instanceId: "i", exitCode: 0)) == .allow)
    if case .allowWithDiagnostic = DPMAppQuitPolicy.decision(for: .launchFailed(generation: 1, instanceId: "i")) {} else {
      Issue.record("launchFailed must allow exit while retaining a diagnostic")
    }
    if case .allowWithDiagnostic = DPMAppQuitPolicy.decision(for: .exitedUnverified(generation: 1, instanceId: "i", exitCode: 7)) {} else {
      Issue.record("exitedUnverified with manager-proven termination and EOF must allow exit with a diagnostic")
    }
    if case let .cancel(message) = DPMAppQuitPolicy.decision(for: .drainUnconfirmed(generation: 1, instanceId: "i", exitCode: 0, stdoutEOF: true, stderrEOF: false)) {
      #expect(message.contains("stderrEOF=false"))
    } else { Issue.record("drainUnconfirmed must block exit and retain missing EOF details") }
    if case let .cancel(message) = DPMAppQuitPolicy.decision(for: .terminationUnconfirmed(generation: 1, instanceId: "i", pid: 456)) {
      #expect(message.contains("456"))
    } else { Issue.record("terminationUnconfirmed must block exit and retain the PID") }
  }

  @Test func appQuitReplyGateAllowsOnlyOnePendingReply() {
    var gate = DPMAppQuitReplyGate()
    let firstBegin = gate.begin()
    let duplicateBegin = gate.begin()
    #expect(firstBegin)
    #expect(!duplicateBegin, "duplicate Cmd-Q must reuse the pending attempt")
    let decision = DPMAppQuitDecision.cancel("unconfirmed")
    let firstComplete = gate.complete(decision)
    let duplicateComplete = gate.complete(decision)
    #expect(firstComplete)
    #expect(!duplicateComplete, "a pending termination may be replied to only once")
    #expect(gate.completedDecision == decision)
    #expect(!gate.isPending)
  }

  @Test(.timeLimit(.minutes(1))) func appQuitCoordinatorAwaitsRealFixtureManager() async throws {
    let (node, nodeSHA256) = try explicitQANode()
    let fixture = try FixtureQAResources.bundledFixtureURL()
    try FixtureQAResources(node: node, fixture: fixture,
      nodeSHA256: nodeSHA256,
      fixtureSHA256: FixtureQAResources.fixtureSHA256).validate()
    let manager = FixtureSessionManager(node: node, fixture: fixture, timeout: 2)
    _ = await manager.start()
    var ready = false
    for _ in 0..<250 {
      let snapshot = await manager.currentState()
      if snapshot.status == .ready { ready = true; break }
      if snapshot.terminal != nil { break }
      try? await Task.sleep(for: .milliseconds(20))
    }
    #expect(ready, "real fixture did not reach READY before the bounded wait")
    let decision = await DPMAppQuitCoordinator.shutdown(manager: manager)
    let state = await manager.currentState()
    print("C3_C1_MANAGER_QUIT terminal=\(String(describing: state.terminal)) decision=\(decision)")
    #expect(decision == .allow)
    guard case let .verified(_, _, exitCode)? = state.terminal else {
      Issue.record("quit coordinator did not wait for verified terminal")
      return
    }
    #expect(exitCode == 0)
    #expect(await manager.start() == .rejectedClosing)
  }
}

struct RuntimeConnectionRegressionTests {
  @Test @MainActor func refreshKeepsOwnedRuntimeAndConnectionIdentity() {
    let url = URL(string: "http://127.0.0.1:43128/mcp")!
    let initial = RuntimeSnapshot(state: .mcpVerified, url: url, accessToken: "fixture-secret", toolCount: 97, detail: "ready")
    let controller = RuntimeHostController(snapshot: initial, discoverIllustrator: {
      IllustratorInstallationSnapshot(applicationPath: "/fixture/Illustrator.app", version: "fixture")
    })
    controller.refreshIllustratorRegistration()
    #expect(controller.snapshot.state == .mcpVerified)
    #expect(controller.snapshot.url == url)
    #expect(controller.snapshot.accessToken == "fixture-secret")
    #expect(controller.snapshot.toolCount == 97)
    #expect(controller.snapshot.illustratorVersion == "fixture")
    #expect(controller.transitions.isEmpty)
  }
  @Test @MainActor func stoppedIdentityAndInstanceStateAreIndependent() {
    let url = URL(string: "http://127.0.0.1:43128/mcp")!
    let running = RuntimeHostController(snapshot: RuntimeSnapshot(state: .mcpVerified, url: url, accessToken: "fixture-secret"))
    let stopped = RuntimeHostController(snapshot: RuntimeSnapshot(state: .notStarted, url: url, accessToken: "fixture-secret"), discoverIllustrator: { .init(applicationPath: nil, version: nil) })
    stopped.refreshIllustratorRegistration()
    #expect(stopped.snapshot.url == url && stopped.snapshot.accessToken == "fixture-secret")
    #expect(stopped.snapshot.state == .notStarted && running.snapshot.state == .mcpVerified)
  }
  @Test @MainActor func diagnosticExportDoesNotSerializeSecretOrDetail() throws {
    let values = [
      "SYNTH_TOKEN_dpmR2_12345678901234567890",
      "Bearer SYNTH_BEARER_dpmR2_12345678901234567890",
      "password=SYNTH_PASSWORD_dpmR2", "api_key=SYNTH_API_KEY_dpmR2",
      #"{"nested":[{"Authorization":"Bearer SYNTH_NESTED_dpmR2"}]}"#,
      #"{\"secret\":\"SYNTH_ESCAPED_dpmR2\"}"#,
      "Error Domain=Fixture Code=1 SYNTH_ERROR_dpmR2"
    ]
    for secret in values {
      let controller = RuntimeHostController(snapshot: RuntimeSnapshot(state: .failed,
        url: URL(string: "http://127.0.0.1:43128/mcp"), accessToken: secret, detail: secret))
      let data = try controller.diagnosticsData()
      let text = String(decoding: data, as: UTF8.self)
      #expect(!text.contains(secret))
      for marker in ["SYNTH_TOKEN_dpmR2", "SYNTH_BEARER_dpmR2", "SYNTH_PASSWORD_dpmR2",
                     "SYNTH_API_KEY_dpmR2", "SYNTH_NESTED_dpmR2", "SYNTH_ESCAPED_dpmR2", "SYNTH_ERROR_dpmR2"] {
        #expect(!text.contains(marker))
      }
      #expect(text.contains("start_or_child_failure"))
      #expect(text.contains("current_app_process_only"))
    }
  }

  @Test @MainActor func diagnosticExportFileUsesSameSafeSerializer() throws {
    let marker = "SYNTH_EXPORT_SENTINEL_dpmR2"
    let controller = RuntimeHostController(snapshot: RuntimeSnapshot(state: .failed,
      url: URL(string: "http://127.0.0.1:43128/mcp"), accessToken: marker, detail: marker))
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("dpm-r2-export-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
                                            attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: directory) }
    let file = directory.appendingPathComponent("diagnostics.json")
    try controller.diagnosticsData().write(to: file, options: .atomic)
    let output = try String(contentsOf: file, encoding: .utf8)
    #expect(!output.contains(marker))
    #expect(output.contains("detailCode"))
    #expect(output.contains("start_or_child_failure"))
  }
}

struct IntegratedDiagnosticTests {
 @Test @MainActor func combinesAllowlistedNodeEventWithoutLeakingOtherFields() throws {
  let base = FileManager.default.temporaryDirectory.appendingPathComponent("dpm-diagnostics-" + UUID().uuidString)
  try FileManager.default.createDirectory(at: base, withIntermediateDirectories: false,
                                          attributes: [.posixPermissions: 0o700])
  defer { try? FileManager.default.removeItem(at: base) }
  let file = base.appendingPathComponent("test-ingress.jsonl")
  let instance = UUID().uuidString.lowercased(), request = UUID().uuidString.lowercased(), ingress = UUID().uuidString.lowercased()
  let payload: [String: Any] = ["time":"2026-11-09T09:30:00.000Z", "runtime":"dpm-lifecycle02-qa", "instanceId":instance, "port":"43128", "pid":123, "event":"admission_result", "ingressId":ingress, "tool":"get_document_info", "requestId":request, "result":"UNKNOWN_EXECUTION_BLOCKED", "authorization":"SENTINEL-SECRET"]
  let data = try JSONSerialization.data(withJSONObject: payload)
  try (data + Data("\n".utf8)).write(to: file)
  let controller = RuntimeHostController(snapshot: RuntimeSnapshot(state: .mcpVerified, url: URL(string: "http://127.0.0.1:43128/mcp"), accessToken: "SENTINEL-SECRET"), runtimeInstanceID: instance, ingressLogURL: file)
  let output = try JSONSerialization.data(withJSONObject: controller.diagnostics(), options: [.prettyPrinted, .sortedKeys])
  let text = String(decoding: output, as: UTF8.self)
  #expect(text.contains("UNKNOWN_EXECUTION_BLOCKED")); #expect(text.contains(request)); #expect(text.contains("NOT_OBSERVED")); #expect(!text.contains("SENTINEL-SECRET"))
  try output.write(to: base.appendingPathComponent("DPM-Diagnostics-sample.json"), options: .atomic)
 }
}
