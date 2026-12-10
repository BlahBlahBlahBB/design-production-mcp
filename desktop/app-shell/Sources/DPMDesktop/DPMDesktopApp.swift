import SwiftUI
import AppKit
import Foundation
import CryptoKit
import DPMRuntimeHostCore
#if DPM_PRODUCT_BUILD
import ServiceManagement
#endif

enum AppLanguage: String, CaseIterable { case system, chinese = "zh-Hans", english = "en" }
enum AppAppearance: String, CaseIterable { case system, light, dark }
enum MainPage: String, CaseIterable, Identifiable { case overview, connection, diagnostics; var id: String { rawValue } }
enum SettingsPage: String, CaseIterable, Identifiable {
  case general, license
  #if DPM_PRODUCT_BUILD
  case updates
  #endif
  var id: String { rawValue }
}
enum ActivationParser { static func normalized(_ input: String) -> String { String(input.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }.prefix(8)) } }

enum FixtureResourceInspection {
  static func result(for url: URL?) -> String {
    guard let url else { return "ERROR · bundled fixture unavailable" }
    guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else {
      return "ERROR · bundled fixture unreadable"
    }
    let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    guard digest == FixtureQAResources.fixtureSHA256 else { return "ERROR · fixture SHA256 mismatch" }
    return "OK · bundled fixture SHA256 verified · \(url.path)"
  }
}

struct FixtureQAConfiguration {
  static let nodePathKey = "DPMQA_NodePath"
  static let nodeSHA256Key = "DPMQA_NodeSHA256"
  static let quitEvidencePathKey = "DPMQA_QuitEvidencePath"
  static let mcpModulesPathKey = "DPMQA_MCPNodeModulesPath"
  static let httpPortKey = "DPMQA_HTTPPort"

  let nodeURL: URL?
  let nodeSHA256: String?
  let fixtureURL: URL?
  let quitEvidenceURL: URL?
  let mcpModulesURL: URL?
  let httpFixtureURL: URL?
  let formalHTTPRuntimeRoot: URL?
  let createWorkCopyQARuntimeRoot: URL?
  let formalHTTPControlURL: URL?
  let httpPort: Int

  init(info: [String: Any], executableURL: URL) {
    let fixture = executableURL.deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("Resources/DPMRuntimeHost_DPMRuntimeHostCore.bundle/QAFixture/control-protocol-fixture.mjs")
      .standardizedFileURL
    let httpFixture = executableURL.deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("Resources/DPMRuntimeHost_DPMRuntimeHostCore.bundle/QAFixture/streamable-http-fixture.mjs")
      .standardizedFileURL
    let resourcesRoot = executableURL.deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("Resources", isDirectory: true)
    let formalRuntimeRoot = resourcesRoot.appendingPathComponent("DPMRuntime", isDirectory: true)
    let createWorkCopyRuntimeRoot = resourcesRoot.appendingPathComponent("DPMRuntimeCreateWorkCopyQA", isDirectory: true)
    let formalControl = resourcesRoot.appendingPathComponent("DPMRuntimeHost_DPMRuntimeHostCore.bundle/HTTPAdapter/formal-http-control-runtime.mjs")
    let manifestData = try? Data(contentsOf: formalRuntimeRoot.appendingPathComponent("runtime-manifest.json"))
    let manifest = manifestData.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    self.init(nodePath: formalRuntimeRoot.appendingPathComponent("node/bin/node").standardizedFileURL.path, nodeSHA256: manifest?["nodeBinarySHA256"] as? String, fixtureURL: fixture,
      quitEvidencePath: nil,
      mcpModulesPath: formalRuntimeRoot.appendingPathComponent("app/node_modules").standardizedFileURL.path, httpFixtureURL: httpFixture,
      formalHTTPRuntimeRoot: formalRuntimeRoot, createWorkCopyQARuntimeRoot: createWorkCopyRuntimeRoot,
      formalHTTPControlURL: formalControl, httpPort: info[Self.httpPortKey] as? Int)
  }

  init(nodePath: String?, nodeSHA256: String?, fixtureURL: URL?, quitEvidencePath: String? = nil,
       mcpModulesPath: String? = nil, httpFixtureURL: URL? = nil,
       formalHTTPRuntimeRoot: URL? = nil, createWorkCopyQARuntimeRoot: URL? = nil,
       formalHTTPControlURL: URL? = nil, httpPort: Int? = nil) {
    if let path = nodePath, !path.isEmpty {
      let candidate = URL(fileURLWithPath: path).standardizedFileURL
      nodeURL = candidate.path == path ? candidate : nil
    } else {
      nodeURL = nil
    }
    self.nodeSHA256 = nodeSHA256
    self.fixtureURL = fixtureURL?.standardizedFileURL
    if let path = mcpModulesPath, path.hasPrefix("/"), URL(fileURLWithPath: path).standardizedFileURL.path == path {
      self.mcpModulesURL = URL(fileURLWithPath: path)
    } else { self.mcpModulesURL = nil }
    self.httpFixtureURL = httpFixtureURL?.standardizedFileURL
    self.formalHTTPRuntimeRoot = formalHTTPRuntimeRoot?.standardizedFileURL
    self.createWorkCopyQARuntimeRoot = createWorkCopyQARuntimeRoot?.standardizedFileURL
    self.httpPort = httpPort == 43130 ? 43130 : 43130
    self.formalHTTPControlURL = formalHTTPControlURL?.standardizedFileURL
    if let path = quitEvidencePath, path.hasPrefix("/"), URL(fileURLWithPath: path).standardizedFileURL.path == path {
      self.quitEvidenceURL = URL(fileURLWithPath: path)
    } else {
      self.quitEvidenceURL = nil
    }
  }

  var managerNodeURL: URL {
    nodeURL ?? URL(fileURLWithPath: "/__dpm_qa_node_configuration_missing__")
  }

  var managerFixtureURL: URL {
    fixtureURL ?? URL(fileURLWithPath: "/__dpm_qa_fixture_missing__")
  }

  var httpManagerFixtureURL: URL { httpFixtureURL ?? URL(fileURLWithPath: "/__dpm_qa_http_fixture_missing__") }
  var formalHTTPManagerControlURL: URL { formalHTTPControlURL ?? URL(fileURLWithPath: "/__dpm_qa_formal_http_control_missing__") }

  func formalHTTPRuntimeURL(_ suffix: String) -> URL? {
    formalHTTPRuntimeRoot?.appendingPathComponent(suffix).standardizedFileURL
  }

  func createWorkCopyQARuntimeURL(_ suffix: String) -> URL? {
    createWorkCopyQARuntimeRoot?.appendingPathComponent(suffix).standardizedFileURL
  }

  func validatedResources() throws -> FixtureQAResources {
    guard let nodeURL, let nodeSHA256, let fixtureURL else {
      throw FixtureQAResources.ValidationError.unavailable
    }
    let resources = FixtureQAResources(node: nodeURL, fixture: fixtureURL,
      nodeSHA256: nodeSHA256, fixtureSHA256: FixtureQAResources.fixtureSHA256)
    try resources.validate()
    return resources
  }
}

private enum DPMResourceBundle {
  static let bundle: Bundle = {
    let url = Bundle.main.resourceURL?.appendingPathComponent("DPMDesktop_DPMDesktop.bundle", isDirectory: true)
    return url.flatMap(Bundle.init(url:)) ?? Bundle.main
  }()
}

enum RuntimeState: String, Sendable { case notStarted = "RUNTIME_NOT_STARTED", starting = "STARTING", httpListening = "HTTP_LISTENING", mcpVerified = "MCP_VERIFIED", stopping = "STOPPING", failed = "FAILED", stopUnconfirmed = "STOP_UNCONFIRMED" }

enum QAHTTPAdapterSelection: String, CaseIterable, Identifiable {
  case fixture
  case formalNonExecution
  case createWorkCopyQA
  var id: String { rawValue }
}

final class ProductChildOutput: @unchecked Sendable {
  private let lock = NSLock()
  private var transcript = ""
#if DPM_PRODUCT_BUILD
  private var inputBuffer = Data()
  private var childSequence: UInt64 = 0
  private var frames: [ProductControlFrame] = []
  private var protocolFailure = false
  private var helloPID: Int?
  private var readyPort: Int?
  private let instanceId: String
  private let generation: UInt64
#endif
  private var stdoutEnded = false
  private var stderrEnded = false
#if DPM_PRODUCT_BUILD
  init(instanceId: String, generation: UInt64) { self.instanceId = instanceId; self.generation = generation }
#else
  init() {}
#endif
  func append(_ data: Data, stream: String) {
    lock.lock(); defer { lock.unlock() }
    if data.isEmpty {
      if stream == "stdout" {
        stdoutEnded = true
        #if DPM_PRODUCT_BUILD
        if !inputBuffer.isEmpty { protocolFailure = true }
        #endif
      } else { stderrEnded = true }
      return
    }
    if let text = String(data: data, encoding: .utf8) { transcript = String((transcript + text).suffix(32_768)) }
#if DPM_PRODUCT_BUILD
    guard stream == "stdout" else { return }
    inputBuffer.append(data)
    if inputBuffer.count > 16 * 1024 && !inputBuffer.contains(0x0a) { protocolFailure = true; return }
    while let newline = inputBuffer.firstIndex(of: 0x0a) {
      let line = Data(inputBuffer[..<newline]); inputBuffer.removeSubrange(...newline)
      do {
        let frame = try ProductControlFrame.decode(line, instanceId: instanceId, generation: generation)
        guard frame.sequence == childSequence + 1 else { protocolFailure = true; return }
        childSequence = frame.sequence
        switch frame.type {
        case "hello":
          guard childSequence == 1, frame.requestId == nil, Set(frame.payload.keys) == ["pid"],
                let pid = frame.payload["pid"] as? Int, pid > 0 else { protocolFailure = true; return }
          helloPID = pid
        case "ready":
          guard childSequence == 2, frame.requestId == nil, Set(frame.payload.keys) == ["pid", "port"],
                let pid = helloPID, frame.payload["pid"] as? Int == pid,
                let port = frame.payload["port"] as? Int, (1...65535).contains(port)
          else { protocolFailure = true; return }
          readyPort = port
        default:
          protocolFailure = true
          return
        }
        frames.append(frame)
      } catch { protocolFailure = true; return }
    }
    if inputBuffer.count > 16 * 1024 { protocolFailure = true }
#endif
  }
#if DPM_PRODUCT_BUILD
  func takeFrames() -> [ProductControlFrame] {
    lock.lock(); defer { lock.unlock() }
    let result = frames; frames.removeAll(keepingCapacity: true); return result
  }
  var controlEnded: Bool { lock.lock(); defer { lock.unlock() }; return stdoutEnded }
  func failed() -> Bool { lock.lock(); defer { lock.unlock() }; return protocolFailure }
  func ready(pid: Int32, port: Int) -> Bool {
    lock.lock(); defer { lock.unlock() }
    return helloPID == Int(pid) && readyPort == port && !protocolFailure
  }
#else
  func ready(pid: Int32, port: Int) -> Bool { false }
#endif
  var drained: Bool { lock.lock(); defer { lock.unlock() }; return stdoutEnded && stderrEnded }
  var tail: String { lock.lock(); defer { lock.unlock() }; return transcript }
}

@MainActor private func runtimeStatusDetail(_ state: RuntimeState, localizer: Localizer) -> String {
  switch state {
  case .notStarted:
    #if DPM_PRODUCT_BUILD
    localizer.text("originalMcpStopped")
    #else
    localizer.text("safePreviewRuntimeNotStarted")
    #endif
  case .starting:
    #if DPM_PRODUCT_BUILD
    localizer.text("originalMcpStarting")
    #else
    localizer.text("httpStartingDetail")
    #endif
  case .httpListening: localizer.text("httpListeningDetail")
  case .mcpVerified:
    #if DPM_PRODUCT_BUILD
    localizer.text("productHandshakeComplete")
    #else
    localizer.text("mcpVerifiedDetail")
    #endif
  case .stopping: localizer.text("httpStoppingDetail")
  case .failed:
    #if DPM_PRODUCT_BUILD
    localizer.text("productHTTPFailed")
    #else
    localizer.text("httpFailedDetail")
    #endif
  case .stopUnconfirmed: localizer.text("httpStopUnconfirmedDetail")
  }
}

struct IllustratorInstallationSnapshot: Sendable, Equatable {
  let applicationPath: String?
  let version: String?

  var isInstalled: Bool { applicationPath != nil }

  static func discover() -> IllustratorInstallationSnapshot {
    let identifier = "com.adobe.illustrator"
    let registered = NSWorkspace.shared.urlForApplication(withBundleIdentifier: identifier)
    let running = NSRunningApplication.runningApplications(withBundleIdentifier: identifier).compactMap(\.bundleURL)
    guard let applicationURL = (running + [registered].compactMap { $0 })
        .first(where: { FileManager.default.fileExists(atPath: $0.path) }) else {
      return IllustratorInstallationSnapshot(applicationPath: nil, version: nil)
    }

    let infoURL = applicationURL.appendingPathComponent("Contents/Info.plist")
    let info: [String: Any]?
    if let data = try? Data(contentsOf: infoURL),
       let value = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any] {
      info = value
    } else {
      info = nil
    }
    let version = (info?["CFBundleShortVersionString"] as? String)
      ?? (info?["CFBundleVersion"] as? String)
    return IllustratorInstallationSnapshot(applicationPath: applicationURL.path, version: version)
  }
}

struct RuntimeSnapshot: Sendable, Equatable {
  static let expectedProductToolCount = 97
  var state: RuntimeState = .notStarted
  var url: URL? = nil
  var accessToken: String? = nil
  var toolCount: Int? = nil
  // Avoid a synchronous LaunchServices lookup while SwiftUI constructs the app root.
  // The existing read-only refresh action performs discovery on explicit user request.
  var illustrator: IllustratorInstallationSnapshot = IllustratorInstallationSnapshot(applicationPath: nil, version: nil)
  var detail: String = "D0 safe preview mode. MCP Runtime is not started."
  var credentialsNeedReconnect = false

  var illustratorVersion: String? { illustrator.version }
  var illustratorPath: String? { illustrator.applicationPath }
}

@MainActor final class RuntimeHostController: ObservableObject {
  @Published private(set) var snapshot: RuntimeSnapshot {
    didSet {
      if oldValue.state != snapshot.state {
        snapshot.illustrator = oldValue.illustrator
        transitions.append(["time": ISO8601DateFormatter().string(from: Date()),
          "from": oldValue.state.rawValue, "to": snapshot.state.rawValue,
          "reason": Self.reason(for: snapshot.state)])
        if transitions.count > 16 { transitions.removeFirst() }
      }
    }
  }
  private(set) var transitions: [[String: String]] = []
  private(set) var lastNodePID: Int32?
  private(set) var lastExitCode: Int32?
  private(set) var lastTerminationReason: String?
  private(set) var lastProcessIdentity: RuntimeProcessIdentityEvidence?
  private var lastIdentityFailure: RuntimeProcessIdentityError?
  private(set) var runtimeInstanceID: String?
  private var ingressLogURL: URL?
  private func makeIngressEnvironment(runID: UUID) -> [String: String] {
    let id = runID.uuidString.lowercased()
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("dpm-diagnostics-\(id)", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
      runtimeInstanceID = id; ingressLogURL = dir.appendingPathComponent("ingress.jsonl")
      return ["DPM_RUNTIME_RUN_ID": id, "DPM_DIAGNOSTIC_INSTANCE_ID": id,
        "DPM_QA_INGRESS_DIAGNOSTICS": ingressLogURL!.path]
    } catch { runtimeInstanceID = nil; ingressLogURL = nil; return [:] }
  }
  private func ingressRecords() -> [[String: Any]] {
    guard let url = ingressLogURL, let data = try? Data(contentsOf: url), data.count <= 128 * 1024,
          let lines = String(data: data, encoding: .utf8)?.split(separator: "\n") else { return [] }
    let allowedEvents: Set<String> = ["http_ingress", "http_result", "http_complete", "admission_entered", "admission_result", "native_dispatch"]
    let allowedResults: Set<String> = ["result_missing", "policy_denied", "unknown_session", "dispatched", "transport_error", "started", "native_returned", "unknown", "COMPLETED", "MCP_BUSY", "HISTORICAL_UNKNOWN_BLOCKED", "UNKNOWN_EXECUTION_BLOCKED", "ADMISSION_BLOCKED"]
    let dateFormat = ISO8601DateFormatter(); dateFormat.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return lines.suffix(256).compactMap { line in
      guard let value = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
            let event = value["event"] as? String, allowedEvents.contains(event),
            let time = value["time"] as? String, dateFormat.date(from: time) != nil,
            let runtime = value["runtime"] as? String, runtime == "dpm-lifecycle02-qa",
            let port = value["port"] as? String, let portNumber = Int(port), (1...65535).contains(portNumber),
            let pid = value["pid"] as? Int, pid > 0,
            let instance = value["instanceId"] as? String, instance == runtimeInstanceID,
            let ingress = value["ingressId"] as? String, UUID(uuidString: ingress) != nil,
            let tool = value["tool"] as? String, ["get_document_info", "[unknown]"].contains(tool) else { return nil }
      if let result = value["result"] as? String, !allowedResults.contains(result) { return nil }
      for key in ["requestId", "dispatchId"] { if let id = value[key] as? String, UUID(uuidString: id) == nil { return nil } }
      var record: [String: Any] = ["time": time, "runtime": runtime, "instanceId": instance, "port": port,
        "pid": pid, "event": event, "ingressId": ingress, "tool": tool,
        "requestId": "NOT_OBSERVED", "dispatchId": "NOT_OBSERVED"]
      for key in ["requestId", "dispatchId", "result", "simulation", "unknownStatus"] { if let v = value[key] as? String { record[key] = v } }
      return record
    }
  }
  private let discoverIllustrator: () -> IllustratorInstallationSnapshot
  init(snapshot: RuntimeSnapshot = RuntimeSnapshot(),
       runtimeInstanceID: String? = nil, ingressLogURL: URL? = nil,
       discoverIllustrator: @escaping () -> IllustratorInstallationSnapshot = { .discover() }) {
    self.snapshot = snapshot
    self.runtimeInstanceID = runtimeInstanceID
    self.ingressLogURL = ingressLogURL
    self.discoverIllustrator = discoverIllustrator
  }
  private static func reason(for state: RuntimeState) -> String {
    switch state {
    case .notStarted: "stopped_or_not_started"
    case .starting: "start_requested"
    case .httpListening: "http_ready"
    case .mcpVerified: "mcp_verified"
    case .stopping: "stop_requested"
    case .failed: "start_or_child_failure"
    case .stopUnconfirmed: "termination_unconfirmed"
    }
  }
  func diagnostics() -> [String: Any] {
    let bundle = Bundle.main
    let identityData = lastProcessIdentity.flatMap { try? JSONEncoder().encode($0) }
    let identity = identityData.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    return ["appBundleId": bundle.bundleIdentifier ?? "unavailable", "appPath": bundle.bundleURL.path,
      "appBuild": bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unavailable",
      "runtimeState": snapshot.state.rawValue, "configuredURL": snapshot.url?.absoluteString ?? "unavailable",
      "nodePID": lastNodePID.map { $0 as Any } ?? "NOT_OBSERVED",
      "nodeExitCode": lastTerminationReason == "exit" ? (lastExitCode.map { $0 as Any } ?? "NOT_OBSERVED") : "NOT_OBSERVED",
      "nodeSignal": lastTerminationReason == "signal" ? (lastExitCode.map { $0 as Any } ?? "NOT_OBSERVED") : "NOT_OBSERVED",
      "toolError": ingressRecords().last?["result"] ?? "NOT_OBSERVED", "requestId": ingressRecords().last?["requestId"] ?? "NOT_OBSERVED", "dispatchId": ingressRecords().last?["dispatchId"] ?? "NOT_OBSERVED",
      "ingressId": ingressRecords().last?["ingressId"] ?? "NOT_OBSERVED", "unknownStatus": ingressRecords().last?["unknownStatus"] ?? "NOT_OBSERVED", "nativeTerminal": "UNKNOWN", "appPID": ProcessInfo.processInfo.processIdentifier, "httpListener": (snapshot.state == .httpListening || snapshot.state == .mcpVerified) ? "READY_CONFIRMED" : "NOT_READY", "detailCode": Self.reason(for: snapshot.state), "stateTransitions": transitions,
      "runtimeInstanceId": runtimeInstanceID ?? "NOT_OBSERVED", "ingressRecords": ingressRecords(),
      "processIdentity": identity ?? NSNull(),
      "processIdentityFailureCode": lastIdentityFailure?.rawValue ?? "NOT_OBSERVED",
      "historyScope": "current_app_process_only"]
  }
  func diagnosticsData() throws -> Data {
    try JSONSerialization.data(withJSONObject: diagnostics(), options: [.prettyPrinted, .sortedKeys])
  }
  @Published private(set) var protocolSnapshot = RuntimeStatusSnapshot.initial
  @Published private(set) var selectedQAHTTPAdapter: QAHTTPAdapterSelection = .formalNonExecution
  private var httpManager: FixtureSessionManager?
  private var httpStateTask: Task<Void, Never>?
  private var operation = false
  private var qaConfiguration: FixtureQAConfiguration?
  #if DPM_QA_BUILD
  private let qaTokenStore = HTTPAccessTokenStore(namespace: .qa)
  #endif
  static let productPort = (Bundle.main.infoDictionary?["DPMHTTPPort"] as? Int) ?? 43136
  static let productURL = URL(string: "http://127.0.0.1:\(productPort)/mcp")!
  private let productTokenStore = LocalMCPCredentialStore()
  private var productChild: Process?
  private var productStdoutPipe: Pipe?
  private var productStderrPipe: Pipe?
  private var productInputHandle: FileHandle?

  private static func productRuntimeLocations(resources: URL) throws -> (node: URL, launcher: URL, root: URL, buildID: String, stateDomain: String, runtimeVersion: String) {
    let root = resources.appendingPathComponent("DPMRuntime", isDirectory: true)
    let node = root.appendingPathComponent("node/bin/node")
    let manifestURL = root.appendingPathComponent("runtime-manifest.json")
    let launcher = resources.appendingPathComponent("DPMRuntimeHost_DPMRuntimeHostCore.bundle/ProductAdapter/product-http-launcher.mjs")
#if DPM_R7_QA_BUILD
    let expectedDomain = "r7a-p0-01-candidate"
    let expectedBundleIdentifier = "com.dpm.desktop.r7a-p0-01-candidate"
#else
    let expectedDomain = "plan-b-qa"
    let expectedBundleIdentifier = "com.dpm.desktop.plan-b-qa"
#endif

    guard let info = Bundle.main.infoDictionary,
          info["CFBundleIdentifier"] as? String == expectedBundleIdentifier,
          let buildID = info["DPMBuildID"] as? String,
          let sourceIdentity = info["DPMSourceIdentitySHA256"] as? String,
          info["DPMRuntimeDomain"] as? String == expectedDomain,
          let runtimeVersion = info["DPMRuntimeVersion"] as? String,
          info["DPMHTTPPort"] as? Int == Self.productPort,
          let data = try? Data(contentsOf: manifestURL),
          let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          manifest["schemaVersion"] as? Int == 1,
          manifest["runtimeMode"] as? String == "original-mcp",
          manifest["runtimeDomain"] as? String == expectedDomain,
          manifest["buildId"] as? String == buildID,
          manifest["sourceIdentitySHA256"] as? String == sourceIdentity,
          let embeddedData = try? Data(contentsOf: resources.appendingPathComponent("BuildIdentity.json")),
          let embedded = try? JSONSerialization.jsonObject(with: embeddedData) as? [String: Any],
          embedded["buildId"] as? String == buildID,
          embedded["sourceFingerprint"] as? String == sourceIdentity,
          embedded["runtimeDomain"] as? String == expectedDomain,
          manifest["runtimeIdentifier"] as? String == "design-production-mcp",
          manifest["originalVersion"] as? String == "v\(runtimeVersion)",
          manifest["runtimeEntrypoint"] as? String == "app/dist/src/mcp/server.js",
          manifest["sourceInputSHA256"] as? String == sourceIdentity,
          manifest["coreBaseCommit"] as? String == embedded["sourceRevision"] as? String,
          manifest["controlProtocol"] as? String == "plan-b.start.stdin-jsonl-v1",
          let expected = manifest["nodeBinarySHA256"] as? String,
          let nodeBytes = try? Data(contentsOf: node),
          SHA256.hash(data: nodeBytes).map({ String(format: "%02x", $0) }).joined() == expected,
          FileManager.default.isExecutableFile(atPath: node.path),
          FileManager.default.fileExists(atPath: root.appendingPathComponent("app/dist/src/mcp/server.js").path),
          FileManager.default.fileExists(atPath: launcher.path) else {
      throw RuntimeHostError.verificationFailed("The bundled product runtime does not match its pinned original MCP manifest.")
    }
    return (node, launcher, root, buildID, expectedDomain, runtimeVersion)
  }

  func startProductHTTP() {
    #if DPM_PRODUCT_BUILD
    guard !operation, productChild == nil,
          snapshot.state == .notStarted || snapshot.state == .failed else { return }
    operation = true
    lastIdentityFailure = nil
    lastProcessIdentity = nil
    lastNodePID = nil
    lastExitCode = nil
    lastTerminationReason = nil
    refreshIllustratorRegistration()
    let url = Self.productURL
    do {
      let runtime = try Self.productRuntimeLocations(resources: Bundle.main.resourceURL!)
#if DPM_R7_QA_BUILD
      let roots = try RuntimeStateRoots.prepareEnvironment(for: .r7ACandidate)
#else
      let roots = try RuntimeStateRoots.prepareEnvironment(for: .planBQA)
#endif
      let runID = UUID()
      let credential = try productTokenStore.loadOrCreate(in: roots.stateRoot, stateRootCreated: roots.stateRootCreated)
      let token = credential.token
      if credential.clientsMustReconnect { snapshot.credentialsNeedReconnect = true }
      let generation = UInt64.random(in: 1...9_007_199_254_740_991)
      let instanceId = runID.uuidString.lowercased()
      runtimeInstanceID = instanceId
      let child = Process()
      child.executableURL = runtime.node
      child.arguments = [runtime.launcher.path]
      child.environment = roots.childEnvironment.merging([
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "DPM_MCP_ACCESS_TOKEN": token, "DPM_MCP_HTTP_PORT": String(Self.productPort),
        "DPM_RUNTIME_BUILD_ID": runtime.buildID, "DPM_RUNTIME_STATE_DOMAIN": runtime.stateDomain,
        "DPM_PRODUCT_INSTANCE_ID": instanceId, "DPM_PRODUCT_GENERATION": String(generation)
      ]) { _, new in new }

      let pipes = try ProductChildPipes(child)
      let input = pipes.input.fileHandleForWriting
      let output = ProductChildOutput(instanceId: instanceId, generation: generation)
      productStdoutPipe = pipes.output
      productStderrPipe = pipes.errors
      productInputHandle = input
      pipes.output.fileHandleForReading.readabilityHandler = { [weak self] handle in
        output.append(handle.availableData, stream: "stdout")
        Task { @MainActor [weak self] in
          guard let self, self.productChild === child, child.isRunning,
                self.lastProcessIdentity?.nodePID == child.processIdentifier else { return }
          if output.failed() || output.controlEnded {
            child.terminate()
            return
          }
          for frame in output.takeFrames() where frame.type == "hello" {
            guard (frame.payload["pid"] as? Int) == Int(child.processIdentifier) else {
              child.terminate()
              return
            }
            do {
              let command = ProductControlFrame(instanceId: instanceId, generation: generation,
                sequence: 1, type: "start")
              try input.write(contentsOf: command.encoded())
            } catch { child.terminate() }
          }
        }
      }
      pipes.errors.fileHandleForReading.readabilityHandler = { handle in
        output.append(handle.availableData, stream: "stderr")
      }
      child.terminationHandler = { [weak self] process in
        Task { @MainActor [weak self] in
          guard let self, self.productChild === process else { return }
          self.lastExitCode = process.terminationStatus
          self.lastTerminationReason = process.terminationReason == .exit ? "exit" : "signal"
          while !output.drained { try? await Task.sleep(for: .milliseconds(50)) }
          guard self.productChild === process else { return }
          let stopped = self.snapshot.state == .stopping
            && process.terminationReason == .exit && process.terminationStatus == 0
          let preserveFailure = self.snapshot.state == .failed
          self.clearProductChild()
          if stopped {
            self.setProductState(.notStarted, token: token, detail: "DPM_HTTP_STOPPED")
          } else if !preserveFailure {
            self.setProductState(.failed, token: token,
              detail: "Original MCP child exited with status \(process.terminationStatus).")
          }
          self.operation = false
        }
      }
      try child.run()
      productChild = child
      lastProcessIdentity = try RuntimeProcessIdentityVerifier.capture(nodePID: child.processIdentifier,
        runID: runID, buildID: runtime.buildID, expectedNode: runtime.node,
        runtimeRoot: runtime.root, bundle: .main)
      lastNodePID = child.processIdentifier
      setProductState(.starting, token: token,
        detail: "Starting the bundled original MCP runtime on loopback.")
      Task { [weak self] in
        guard let self else { return }
        do {
          let deadline = Date().addingTimeInterval(15)
          var session: String?
          while Date() < deadline && child.isRunning && self.snapshot.state == .starting {
            if output.ready(pid: child.processIdentifier, port: Self.productPort),
               let candidate = try? await Self.initialize(url, token: token, expectedServerVersion: runtime.runtimeVersion) {
              session = candidate
              break
            }
            try await Task.sleep(for: .milliseconds(100))
          }
          guard self.productChild === child, self.snapshot.state == .starting else { return }
          guard let session else {
            throw RuntimeHostError.verificationFailed("The original MCP child did not become ready.")
          }
          self.setProductState(.httpListening, token: token,
            detail: "Authenticated original MCP listener confirmed.")
          let tools = try await Self.toolsList(url, token: token, session: session)
          try await Self.closeSession(url, token: token, session: session)
          guard self.productChild === child, self.snapshot.state == .httpListening else { return }
          guard child.isRunning else { throw RuntimeHostError.childExitedEarly(child.terminationStatus) }
          guard tools.count == RuntimeSnapshot.expectedProductToolCount,
                Set(tools).count == RuntimeSnapshot.expectedProductToolCount else {
            throw RuntimeHostError.verificationFailed("Expected \(RuntimeSnapshot.expectedProductToolCount) original MCP tools, received \(tools.count).")
          }
          self.setProductState(.mcpVerified, token: token, toolCount: tools.count, detail: "Authenticated MCP initialize and tools/list verified.")
        } catch {
          guard self.productChild === child, self.snapshot.state != .stopping else { return }
          self.setProductState(.failed, detail: error.localizedDescription)
          if child.isRunning { child.terminate() }
        }
        self.operation = false
      }
    } catch {
      lastIdentityFailure = error as? RuntimeProcessIdentityError
      setProductState(.failed, detail: (error as? LocalMCPCredentialStore.Failure)?.rawValue ?? error.localizedDescription)
      if let child = productChild {
        if child.isRunning { child.terminate() }
      } else {
        clearProductChild()
        operation = false
      }
    }
    #endif
  }

  private func setProductState(_ status: RuntimeState, token: String? = nil, toolCount: Int? = nil, detail: String) {
    snapshot = RuntimeSnapshot(state: status, url: Self.productURL, accessToken: token,
      toolCount: toolCount, illustrator: snapshot.illustrator, detail: detail,
      credentialsNeedReconnect: snapshot.credentialsNeedReconnect)
  }

  private func clearProductChild() {
    try? productInputHandle?.close()
    productInputHandle = nil
    productChild = nil
    productStdoutPipe = nil
    productStderrPipe = nil
  }

  func stopProductHTTP() {
    guard let child = productChild, snapshot.state != .stopping else { return }
    operation = true
    setProductState(.stopping, token: snapshot.accessToken,
      detail: "Closing MCP sessions and waiting for active operations.")
    if child.isRunning { child.terminate() }
  }

  func shutdownProductHTTPForAppExit() async -> Bool {
    guard let child = productChild else { return true }
    stopProductHTTP()
    let deadline = Date().addingTimeInterval(4)
    while productChild === child && Date() < deadline {
      try? await Task.sleep(for: .milliseconds(50))
    }
    return productChild !== child
  }

  func configureQA(_ configuration: FixtureQAConfiguration) { qaConfiguration = configuration }

  func prepareQAConnectionIdentity() {
    #if DPM_QA_BUILD
    guard !operation, httpManager == nil else { return }
    do {
      let token = try qaTokenStore.loadOrCreateToken()
      snapshot = RuntimeSnapshot(state: .notStarted, url: selectedQAHTTPURL,
        accessToken: token)
    } catch {
      snapshot = RuntimeSnapshot(state: .failed, url: selectedQAHTTPURL,
        detail: "DPM_HTTP_TOKEN_UNAVAILABLE:\(error.localizedDescription)")
    }
    #endif
  }

  var selectedQAHTTPURL: URL {
    switch selectedQAHTTPAdapter {
    case .fixture: URL(string: "http://127.0.0.1:43130/mcp")!
    case .formalNonExecution: URL(string: "http://127.0.0.1:43130/mcp")!
    case .createWorkCopyQA: HTTPMCPConnectionIdentity.qaDocumentInfoURL
    }
  }

  func selectQAHTTPAdapter(_ adapter: QAHTTPAdapterSelection) {
    guard !operation, httpManager == nil else { return }
    guard adapter == .formalNonExecution else { return }
    selectedQAHTTPAdapter = adapter
    prepareQAConnectionIdentity()
  }

  func startQAHTTP() {
    #if DPM_QA_BUILD
    guard !operation, snapshot.state == .notStarted || snapshot.state == .failed,
          let configuration = qaConfiguration, let node = configuration.nodeURL,
          let fixture = configuration.httpFixtureURL, let modules = configuration.mcpModulesURL else { return }
    operation = true
    lastNodePID = nil; lastExitCode = nil; lastTerminationReason = nil
    let stableURL = selectedQAHTTPURL
    let savedToken = snapshot.accessToken
    snapshot = RuntimeSnapshot(state: .starting, url: stableURL, accessToken: savedToken,
      detail: "Starting QA HTTP on the fixed loopback port; readiness is not confirmed yet.")
    Task { [weak self] in
      guard let self else { return }
      var tokenForSnapshot = savedToken
      do {
        guard let nodeSHA = configuration.nodeSHA256, let legacyFixture = configuration.fixtureURL else {
          throw RuntimeHostError.verificationFailed("Explicit QA runtime resource configuration is incomplete.")
        }
        try FixtureQAResources(node: node, fixture: legacyFixture, nodeSHA256: nodeSHA,
          fixtureSHA256: FixtureQAResources.fixtureSHA256).validate()
        let sdkManifestURL = modules.appendingPathComponent("@modelcontextprotocol/sdk/package.json")
        let sdkVersion = (try? Data(contentsOf: sdkManifestURL)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["version"] as? String
        guard sdkVersion == "1.30.0", let fixtureBytes = try? Data(contentsOf: fixture),
              SHA256.hash(data: fixtureBytes).map({ String(format: "%02x", $0) }).joined() == FixtureQAResources.httpFixtureSHA256,
              FileManager.default.fileExists(atPath: modules.appendingPathComponent("@modelcontextprotocol/sdk/dist/esm/server/streamableHttp.js").path) else {
          throw RuntimeHostError.verificationFailed("Bundled QA HTTP fixture or installed MCP SDK validation failed.")
        }
        let runID = UUID()
        let token = try self.qaTokenStore.loadOrCreateToken(runID: runID)
        tokenForSnapshot = token
        let port = configuration.httpPort
        let manager = FixtureSessionManager(node: node, fixture: fixture, timeout: 12, testEnvironment: [
          "DPM_MCP_ACCESS_TOKEN": token, "DPM_MCP_HTTP_PORT": String(port),
          "DPM_QA_MCP_NODE_MODULES": modules.path,
        ].merging(self.makeIngressEnvironment(runID: runID)) { _, new in new })
        self.httpManager = manager
        let updates = await manager.stateUpdates()
        self.httpStateTask = Task { [weak self] in
          for await update in updates {
            guard let self, !Task.isCancelled else { break }
            if update.terminal != nil && self.snapshot.state != .stopping {
              let evidence = await manager.currentProcessEvidence()
              self.lastExitCode = evidence?.exitCode; self.lastTerminationReason = evidence?.terminationReason
              guard self.snapshot.state != .stopping else { continue }
              self.snapshot = RuntimeSnapshot(state: .failed, url: self.snapshot.url,
                accessToken: self.snapshot.accessToken, detail: "QA HTTP child exited unexpectedly; termination=\(self.lastTerminationReason ?? "NOT_OBSERVED"), code=\(self.lastExitCode.map(String.init) ?? "NOT_OBSERVED").")
            }
          }
        }
        _ = await manager.start()
        self.lastNodePID = await manager.currentProcessIdentifier()
        let readyDeadline = Date().addingTimeInterval(12)
        while Date() < readyDeadline {
          let state = await manager.currentState()
          if state.status == .ready { break }
          if state.terminal != nil { throw RuntimeHostError.verificationFailed("QA HTTP fixture did not reach listener readiness.") }
          try await Task.sleep(for: .milliseconds(40))
        }
        guard await manager.currentState().status == .ready else { throw RuntimeHostError.readinessTimedOut }
        let url = stableURL
        self.snapshot = RuntimeSnapshot(state: .httpListening, url: url, accessToken: token, detail: "Loopback listener confirmed by fixture ready frame.")
        let session = try await Self.initialize(url, token: token)
        let names = try await Self.toolsList(url, token: token, session: session)
        guard Set(names) == Set(["qa_sim_success", "qa_sim_result_missing", "qa_sim_probe"]) else { throw RuntimeHostError.verificationFailed("QA fixture returned an unexpected tools/list surface.") }
        guard await manager.currentState().terminal == nil else { throw RuntimeHostError.verificationFailed("HTTP child exited during MCP verification.") }
        self.snapshot = RuntimeSnapshot(state: .mcpVerified, url: url, accessToken: token, toolCount: names.count, detail: "Authenticated MCP initialize and tools/list verified.")
      } catch {
        let evidence = await self.httpManager?.currentProcessEvidence()
        let detail = evidence?.portConflictDetected == true
          ? "DPM_HTTP_PORT_CONFLICT"
          : error.localizedDescription
        self.snapshot = RuntimeSnapshot(state: .failed, url: stableURL, accessToken: tokenForSnapshot, detail: detail)
        if let manager = self.httpManager {
          let terminal = await manager.stop()
          switch terminal {
          case .verified?, .exitedUnverified?, .launchFailed?:
            self.httpStateTask?.cancel(); self.httpStateTask = nil; self.httpManager = nil
          case .terminationUnconfirmed?, .drainUnconfirmed?:
            self.snapshot.state = .stopUnconfirmed
          case nil:
            break
          }
        }
      }
      self.operation = false
    }
    #endif
  }

  /// Starts the bundled formal HTTP adapter in QA's permanently non-executing mode.
  /// Its hard-deny is in the HTTP request dispatcher and cannot be changed by this UI.
  func startQAFormalHTTP() {
    startQAHTTPRuntime(createWorkCopyOnly: false)
  }

  func startQACreateWorkCopyHTTP() {
    startQAHTTPRuntime(createWorkCopyOnly: true)
  }

  private func startQAHTTPRuntime(createWorkCopyOnly: Bool) {
    #if DPM_QA_BUILD
    guard !operation, snapshot.state == .notStarted || snapshot.state == .failed,
          let configuration = qaConfiguration else { return }
    guard let root = (createWorkCopyOnly ? configuration.createWorkCopyQARuntimeRoot : configuration.formalHTTPRuntimeRoot),
          FileManager.default.fileExists(atPath: configuration.formalHTTPManagerControlURL.path) else {
      snapshot = RuntimeSnapshot(state: .failed, url: selectedQAHTTPURL,
        accessToken: snapshot.accessToken, detail: "DPM_HTTP_RUNTIME_UNAVAILABLE")
      return
    }
    operation = true
    lastNodePID = nil; lastExitCode = nil; lastTerminationReason = nil
    let stableURL = selectedQAHTTPURL
    let port = configuration.httpPort
    let savedToken = snapshot.accessToken
      snapshot = RuntimeSnapshot(state: .starting, url: stableURL, accessToken: savedToken,
      detail: createWorkCopyOnly ? "Starting isolated create_work_copy-only QA HTTP." : "Starting the bundled formal HTTP adapter in non-execution QA mode.")
    Task { [weak self] in
      guard let self else { return }
      var tokenForSnapshot = savedToken
      do {
        let runtime = try createWorkCopyOnly ? Self.validateCreateWorkCopyQARuntime(root) : Self.validateFormalHTTPRuntime(root)
        let environmentRoots = try RuntimeStateRoots.prepareEnvironment(for: .qa)
        let runID = UUID()
        let token = try self.qaTokenStore.loadOrCreateToken(runID: runID)
        tokenForSnapshot = token
        let launchedToken = token
        let manager = FixtureSessionManager(node: runtime.node, fixture: configuration.formalHTTPManagerControlURL,
          timeout: 12, testEnvironment: [
            "DPM_MCP_ACCESS_TOKEN": token,
            "DPM_MCP_HTTP_PORT": String(port),
            "DPM_HTTP_MCP_ENTRYPOINT": runtime.entrypoint.path,
            "DPM_RUNTIME_STATE_ROOT": environmentRoots.stateRoot.path,
            "DPM_RUNTIME_RUN_ID": runID.uuidString.lowercased(),
          ].merging(environmentRoots.childEnvironment) { _, new in new }
            .merging(self.makeIngressEnvironment(runID: runID)) { _, new in new })
        self.httpManager = manager
        let updates = await manager.stateUpdates()
        self.httpStateTask = Task { [weak self] in
          for await update in updates {
            guard let self, !Task.isCancelled else { break }
            if update.terminal != nil && self.snapshot.state != .stopping {
              let evidence = await manager.currentProcessEvidence()
              self.lastExitCode = evidence?.exitCode; self.lastTerminationReason = evidence?.terminationReason
              guard self.snapshot.state != .stopping else { continue }
              self.snapshot = RuntimeSnapshot(state: .failed, url: stableURL,
                accessToken: launchedToken, detail: "QA HTTP child exited unexpectedly; termination=\(self.lastTerminationReason ?? "NOT_OBSERVED"), code=\(self.lastExitCode.map(String.init) ?? "NOT_OBSERVED").")
            }
          }
        }
        _ = await manager.start()
        self.lastNodePID = await manager.currentProcessIdentifier()
        let deadline = Date().addingTimeInterval(12)
        while Date() < deadline {
          let state = await manager.currentState()
          if state.status == .ready { break }
          if state.terminal != nil { throw RuntimeHostError.verificationFailed("Formal HTTP child did not confirm its bound listener.") }
          try await Task.sleep(for: .milliseconds(40))
        }
        guard await manager.currentState().status == .ready else { throw RuntimeHostError.readinessTimedOut }
        self.snapshot = RuntimeSnapshot(state: .httpListening, url: stableURL, accessToken: token,
          detail: "Bundled formal adapter confirmed its 127.0.0.1 listener.")
        let session = try await Self.initialize(stableURL, token: token)
        let names = try await Self.toolsList(stableURL, token: token, session: session)
        guard names.count == RuntimeSnapshot.expectedProductToolCount,
              Set(names).count == RuntimeSnapshot.expectedProductToolCount,
              names.contains("illustrator_status"), names.contains("create_work_copy") else {
          throw RuntimeHostError.verificationFailed("Formal adapter returned an incomplete tools/list surface.")
        }
        guard await manager.currentState().terminal == nil else { throw RuntimeHostError.verificationFailed("HTTP child exited during MCP verification.") }
        self.snapshot = RuntimeSnapshot(state: .mcpVerified, url: stableURL, accessToken: token,
          toolCount: names.count, detail: createWorkCopyOnly
            ? "Formal MCP registration verified; QA HTTP allows only create_work_copy."
            : "97-tool MCP discovered. QA tracked-read policy and historical recovery gates remain active.")
      } catch {
        let evidence = await self.httpManager?.currentProcessEvidence()
        let childDetail = evidence.map { evidence in
          "childPID=\(evidence.pid.map(String.init) ?? "none") exited=\(evidence.exited) exitCode=\(evidence.exitCode.map(String.init) ?? "unknown") hello=\(evidence.helloSeen) ready=\(evidence.readySeen) stderr=\(evidence.stderrTail)"
        }
        let detail = evidence?.portConflictDetected == true
          ? "DPM_HTTP_PORT_CONFLICT \(childDetail ?? "childEvidence=unavailable")"
          : "\(error.localizedDescription) \(childDetail ?? "childEvidence=unavailable")"
        self.snapshot = RuntimeSnapshot(state: .failed, url: stableURL, accessToken: tokenForSnapshot, detail: detail)
        if let manager = self.httpManager {
          let terminal = await manager.stop()
          switch terminal {
          case .verified?, .exitedUnverified?, .launchFailed?:
            self.httpStateTask?.cancel(); self.httpStateTask = nil; self.httpManager = nil
          case .terminationUnconfirmed?, .drainUnconfirmed?: self.snapshot.state = .stopUnconfirmed
          case nil: break
          }
        }
      }
      self.operation = false
    }
    #endif
  }

  func stopQAHTTP() {
    #if DPM_QA_BUILD
    guard !operation, let manager = httpManager else { return }
    let savedURL = snapshot.url ?? selectedQAHTTPURL
    let savedToken = snapshot.accessToken
    operation = true
    snapshot = RuntimeSnapshot(state: .stopping, url: savedURL, accessToken: savedToken,
      detail: "Waiting for HTTP adapter shutdown and process/pipe termination evidence.")
    Task { [weak self] in
      guard let self else { return }
      let result = await manager.stop()
      self.lastExitCode = await manager.currentProcessEvidence()?.exitCode
      self.lastTerminationReason = await manager.currentProcessEvidence()?.terminationReason
      if case .verified = result {
        self.httpStateTask?.cancel(); self.httpStateTask = nil
        self.httpManager = nil
        self.snapshot = RuntimeSnapshot(state: .notStarted, url: savedURL,
          accessToken: savedToken, detail: "DPM_HTTP_STOPPED")
      } else {
        self.snapshot = RuntimeSnapshot(state: .stopUnconfirmed, url: savedURL, accessToken: savedToken, detail: "QA HTTP child termination is not verified.")
      }
      self.operation = false
    }
    #endif
  }

  func shutdownQAHTTPForAppExit() async -> FixtureSessionManager.TerminalResult? {
    guard let httpManager else { return nil }
    let result = await httpManager.shutdownForAppExit()
    lastExitCode = await httpManager.currentProcessEvidence()?.exitCode
    lastTerminationReason = await httpManager.currentProcessEvidence()?.terminationReason
    if case .verified = result {
      httpStateTask?.cancel(); httpStateTask = nil; self.httpManager = nil
      snapshot = RuntimeSnapshot(state: .notStarted, url: snapshot.url ?? selectedQAHTTPURL,
        accessToken: snapshot.accessToken, detail: "DPM_HTTP_STOPPED_ON_QUIT")
    }
    else if result != nil { snapshot = RuntimeSnapshot(state: .stopUnconfirmed, url: snapshot.url ?? selectedQAHTTPURL, accessToken: snapshot.accessToken, detail: "App exit could not confirm QA HTTP fixture termination.") }
    return result
  }

  private static func initialize(_ url: URL, token: String, expectedServerVersion: String? = nil) async throws -> String {
    let (data, response) = try await request(url, token: token, session: nil, body: ["jsonrpc":"2.0", "id":1, "method":"initialize", "params":["protocolVersion":"2025-06-18", "capabilities":[:], "clientInfo":["name":"DPM Desktop readiness probe", "version":"1"]]])
    guard (200...299).contains(response.statusCode), let sid = response.value(forHTTPHeaderField: "mcp-session-id"), !sid.isEmpty,
          let object = try responseObject(data), object["jsonrpc"] as? String == "2.0", object["id"] as? Int == 1,
          let result = object["result"] as? [String: Any] else { throw RuntimeHostError.invalidMcpResponse("MCP initialize was not a valid JSON-RPC success response.") }
    if let expectedServerVersion {
      guard let serverInfo = result["serverInfo"] as? [String: Any],
            serverInfo["version"] as? String == expectedServerVersion else {
        throw RuntimeHostError.invalidMcpResponse("MCP serverInfo version did not match the embedded Runtime manifest.")
      }
    }
    _ = try await request(url, token: token, session: sid, body: ["jsonrpc":"2.0", "method":"notifications/initialized"])
    return sid
  }

  private static func toolsList(_ url: URL, token: String, session: String) async throws -> [String] {
    let (data, response) = try await request(url, token: token, session: session, body: ["jsonrpc":"2.0", "id":2, "method":"tools/list", "params":[:]])
    guard (200...299).contains(response.statusCode), let object = try responseObject(data),
          object["jsonrpc"] as? String == "2.0", object["id"] as? Int == 2,
          let result = object["result"] as? [String: Any], let tools = result["tools"] as? [[String: Any]] else {
      throw RuntimeHostError.invalidMcpResponse("MCP tools/list was not a valid JSON-RPC success response.")
    }
    return tools.compactMap { $0["name"] as? String }.sorted()
  }

  private static func closeSession(_ url: URL, token: String, session: String) async throws {
    var request = URLRequest(url: url); request.httpMethod = "DELETE"; request.timeoutInterval = 5
    request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
    request.setValue("2025-06-18", forHTTPHeaderField: "mcp-protocol-version")
    request.setValue(session, forHTTPHeaderField: "mcp-session-id")
    let (_, response) = try await URLSession.shared.data(for: request)
    guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
      throw RuntimeHostError.invalidMcpResponse("The Desktop readiness probe session did not close cleanly.")
    }
  }

  private struct FormalRuntime { let node: URL; let entrypoint: URL }

  private static func validateFormalHTTPRuntime(_ root: URL) throws -> FormalRuntime {
    let manifestURL = root.appendingPathComponent("runtime-manifest.json")
    let data = try Data(contentsOf: manifestURL)
    guard let manifest = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          manifest["schemaVersion"] as? Int == 1,
          manifest["formalSourceBaseRevision"] as? String == "9716d156f02f38ebaf4c19fc1c8dd89aa66ba77e",
          manifest["toolCallPolicy"] as? String == "QA_TRACKED_READ_ONLY:get_document_info",
          manifest["mcpSDKVersion"] as? String == "1.30.0",
          manifest["runtimeEntrypoint"] as? String == "app/dist/src/mcp/http.js" else {
      throw RuntimeHostError.verificationFailed("Bundled formal HTTP runtime manifest or hard-deny policy is invalid.")
    }
    let node = root.appendingPathComponent("node/bin/node")
    let entrypoint = root.appendingPathComponent("app/dist/src/mcp/http.js")
    guard FileManager.default.isExecutableFile(atPath: node.path),
          FileManager.default.fileExists(atPath: entrypoint.path),
          let expected = manifest["nodeBinarySHA256"] as? String else {
      throw RuntimeHostError.verificationFailed("Bundled formal HTTP runtime files are incomplete.")
    }
    let nodeHash = SHA256.hash(data: try Data(contentsOf: node)).map { String(format: "%02x", $0) }.joined()
    guard nodeHash == expected else { throw RuntimeHostError.verificationFailed("Bundled formal Node runtime hash does not match its manifest.") }
    return FormalRuntime(node: node, entrypoint: entrypoint)
  }

  private static func validateCreateWorkCopyQARuntime(_ root: URL) throws -> FormalRuntime {
    let data = try Data(contentsOf: root.appendingPathComponent("runtime-manifest.json"))
    guard let manifest = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          manifest["runtimeIdentifier"] as? String == "dpm-mvp05a-create-work-copy-qa",
          manifest["toolCallPolicy"] as? String == "QA_ALLOWLIST:create_work_copy",
          manifest["runtimeEntrypoint"] as? String == "app/dist/tests/qa/create-work-copy-http-launcher.js",
          manifest["qaLauncherPath"] as? String == "app/dist/tests/qa/create-work-copy-http-launcher.js",
          manifest["mcpSDKVersion"] as? String == "1.30.0" else {
      throw RuntimeHostError.verificationFailed("Bundled create_work_copy QA runtime manifest or allowlist policy is invalid.")
    }
    let node = root.appendingPathComponent("node/bin/node")
    let entrypoint = root.appendingPathComponent("app/dist/tests/qa/create-work-copy-http-launcher.js")
    guard FileManager.default.isExecutableFile(atPath: node.path),
          FileManager.default.fileExists(atPath: entrypoint.path),
          let expected = manifest["nodeBinarySHA256"] as? String else {
      throw RuntimeHostError.verificationFailed("Bundled create_work_copy QA runtime files are incomplete.")
    }
    let nodeHash = SHA256.hash(data: try Data(contentsOf: node)).map { String(format: "%02x", $0) }.joined()
    guard nodeHash == expected else { throw RuntimeHostError.verificationFailed("QA runtime Node hash does not match its manifest.") }
    return FormalRuntime(node: node, entrypoint: entrypoint)
  }

  private static func request(_ url: URL, token: String, session: String?, body: [String: Any]) async throws -> (Data, HTTPURLResponse) {
    var request = URLRequest(url: url); request.httpMethod = "POST"; request.timeoutInterval = 5
    request.setValue("application/json", forHTTPHeaderField: "content-type"); request.setValue("application/json, text/event-stream", forHTTPHeaderField: "accept")
    request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization"); request.setValue("2025-06-18", forHTTPHeaderField: "mcp-protocol-version")
    if let session { request.setValue(session, forHTTPHeaderField: "mcp-session-id") }
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (data, response) = try await URLSession.shared.data(for: request)
    guard let http = response as? HTTPURLResponse else { throw RuntimeHostError.invalidMcpResponse("MCP endpoint returned no HTTP response.") }
    return (data, http)
  }

  private static func responseObject(_ data: Data) throws -> [String: Any]? {
    if let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { return value }
    let text = String(data: data, encoding: .utf8) ?? ""
    for line in text.split(separator: "\n") where line.hasPrefix("data:") {
      if let value = try? JSONSerialization.jsonObject(with: Data(line.dropFirst(5).trimmingCharacters(in: .whitespaces).utf8)) as? [String: Any] { return value }
    }
    return nil
  }

  func refreshIllustratorRegistration() {
    snapshot.illustrator = discoverIllustrator()
  }
}

@MainActor final class Localizer: ObservableObject {
  @Published var preference: String {
    didSet {
      UserDefaults.standard.set(preference, forKey: "dpm.language")
      #if DPM_PRODUCT_BUILD
      SparkleUpdates.persistLanguage(preference)
      #endif
    }
  }
  @Published var appearancePreference: String {
    didSet { UserDefaults.standard.set(appearancePreference, forKey: "dpm.appearance") }
  }
  @Published var settingsPage: SettingsPage {
    didSet { UserDefaults.standard.set(settingsPage.rawValue, forKey: "dpm.settings.page") }
  }

  init() {
    preference = UserDefaults.standard.string(forKey: "dpm.language") ?? AppLanguage.system.rawValue
    appearancePreference = UserDefaults.standard.string(forKey: "dpm.appearance") ?? AppAppearance.system.rawValue
    settingsPage = SettingsPage(rawValue: UserDefaults.standard.string(forKey: "dpm.settings.page") ?? "general") ?? .general
    NotificationCenter.default.addObserver(forName: NSLocale.currentLocaleDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
      Task { @MainActor in self?.objectWillChange.send() }
    }
  }


  var effectiveLocale: Locale {
    switch AppLanguage(rawValue: preference) ?? .system {
    case .system: .current
    case .chinese: Locale(identifier: AppLanguage.chinese.rawValue)
    case .english: Locale(identifier: AppLanguage.english.rawValue)
    }
  }

  func text(_ key: String) -> String {
    let language = AppLanguage(rawValue: preference) ?? .system
    let code = language == .system
      ? (effectiveLocale.language.languageCode?.identifier == "zh" ? AppLanguage.chinese.rawValue : AppLanguage.english.rawValue)
      : language.rawValue
    let languageBundle = DPMResourceBundle.bundle.url(forResource: code.lowercased(), withExtension: "lproj").flatMap { Bundle(path: $0.path) } ?? DPMResourceBundle.bundle
    return languageBundle.localizedString(forKey: key, value: key, table: "Localizable")
  }
}

@MainActor final class DPMAppState: ObservableObject {
  @Published var page: MainPage = .overview
  @Published var activationCode = Array(repeating: "", count: 8)
  @Published var tokenVisible = false
  @Published var toast: String?
  /// QA preview is process-local and is never persisted as license state.
  @Published private(set) var previewUnlocked = false
  let settings: Localizer
  #if DPM_PRODUCT_BUILD
  let updates = SparkleUpdates()
  #endif
  var requestActivationWindow: (() -> Void)?
  var dismissActivationWindow: (() -> Void)?
  var activationCompleted: (() -> Void)?
  let runtime = RuntimeHostController()
  let fixtureManager: FixtureSessionManager
  @Published private(set) var fixtureState: FixtureSessionManager.StateSnapshot?
  @Published private(set) var fixtureResourceResult = "resourceNotChecked"
  @Published private(set) var fixtureResourceDetails = ""
  @Published private(set) var fixtureResourcesValidated = false
  @Published private(set) var fixtureOperationMessage = ""
  @Published private(set) var fixtureEvidenceMessage = ""
  @Published private(set) var fixtureProcessID: Int32?
  @Published private(set) var fixtureOperationInProgress = false
  private(set) var fixtureStartAttempted = false
  private let fixtureQAConfiguration: FixtureQAConfiguration
  private var fixtureOperationTask: Task<Void, Never>?

  init(settings: Localizer) {
    self.settings = settings
    let executable = URL(fileURLWithPath: CommandLine.arguments.first ?? "/DPMDesktop.app/Contents/MacOS/DPMDesktop")
    let configuration = FixtureQAConfiguration(info: Bundle.main.infoDictionary ?? [:], executableURL: executable)
    fixtureQAConfiguration = configuration
    runtime.configureQA(configuration)
    // Explicit local QA bundle configuration only. No PATH lookup, download, or Node copy.
    fixtureManager = FixtureSessionManager(node: configuration.managerNodeURL, fixture: configuration.managerFixtureURL)
    #if DPM_QA_BUILD
    checkFixtureResource()
    #endif
    #if DPM_PRODUCT_BUILD
    previewUnlocked = true
    Task { [weak self] in self?.runtime.startProductHTTP() }
    #endif
  }

  var canStartFixture: Bool {
    Self.startIsAllowed(resourcesValidated: fixtureResourcesValidated, attempted: fixtureStartAttempted,
      operationInProgress: fixtureOperationInProgress, terminal: fixtureState?.terminal)
  }

  var fixtureQuitEvidenceURL: URL? { fixtureQAConfiguration.quitEvidenceURL }

  nonisolated static func startIsAllowed(resourcesValidated: Bool, attempted: Bool, operationInProgress: Bool,
    terminal: FixtureSessionManager.TerminalResult?) -> Bool {
    resourcesValidated && !attempted && !operationInProgress && terminal == nil
  }

  var canStopFixture: Bool {
    fixtureStartAttempted && !fixtureOperationInProgress && fixtureState?.terminal == nil
  }

  func observeFixtureState() async {
    let updates = await fixtureManager.stateUpdates()
    for await snapshot in updates {
      guard !Task.isCancelled else { break }
      fixtureState = snapshot
    }
  }

  func checkFixtureResource() {
    do {
      let resources = try fixtureQAConfiguration.validatedResources()
      fixtureResourcesValidated = true
      fixtureResourceResult = "resourceVerified"
      fixtureResourceDetails = "\(settings.text("qaNodePathLabel")): \(resources.node.path)\n\(settings.text("qaFixturePathLabel")): \(resources.fixture.path)\nNode SHA256: \(fixtureQAConfiguration.nodeSHA256 ?? "unknown")\nFixture SHA256: \(FixtureQAResources.fixtureSHA256)"
    } catch let error as FixtureQAResources.ValidationError {
      fixtureResourcesValidated = false
      switch error {
      case .unavailable: fixtureResourceResult = "resourceMissing"
      case .invalidDigest: fixtureResourceResult = "resourceInvalidDigest"
      case .digestMismatch: fixtureResourceResult = "resourceDigestMismatch"
      }
    } catch {
      fixtureResourcesValidated = false
      fixtureResourceResult = "resourceValidationError"
      fixtureResourceDetails = settings.text("resourceValidationDetail")
    }
  }

  func startFixture() {
    guard canStartFixture, fixtureOperationTask == nil else { return }
    fixtureStartAttempted = true
    fixtureOperationInProgress = true
    fixtureOperationMessage = settings.text("qaStartRequested")
    fixtureOperationTask = Task { [weak self] in
      guard let self else { return }
      let result = await self.fixtureManager.start()
      switch result {
      case let .accepted(status):
        self.fixtureProcessID = await self.fixtureManager.currentProcessEvidence()?.pid
        self.fixtureOperationMessage = String(format: self.settings.text("qaStartAccepted"), status.rawValue)
      case .rejectedClosing:
        self.fixtureOperationMessage = self.settings.text("qaStartRejectedClosing")
      case .rejectedAlreadyUsed:
        self.fixtureOperationMessage = self.settings.text("qaStartRejectedUsed")
      }
      self.fixtureOperationInProgress = false
      self.fixtureOperationTask = nil
    }
  }

  func stopFixture() {
    guard canStopFixture, fixtureOperationTask == nil else { return }
    fixtureOperationInProgress = true
    fixtureOperationMessage = settings.text("qaStopRequested")
    fixtureOperationTask = Task { [weak self] in
      guard let self else { return }
      let result = await self.fixtureManager.stop()
      switch result {
      case let .verified(_, _, code): self.fixtureOperationMessage = String(format: self.settings.text("qaStopVerified"), code)
      case let .launchFailed(generation, instanceId): self.fixtureOperationMessage = String(format: self.settings.text("qaStopLaunchFailed"), generation, instanceId)
      case let .exitedUnverified(generation, instanceId, code): self.fixtureOperationMessage = String(format: self.settings.text("qaStopExitedUnverified"), generation, instanceId, code.map(String.init) ?? "unknown")
      case let .drainUnconfirmed(generation, instanceId, code, stdoutEOF, stderrEOF): self.fixtureOperationMessage = String(format: self.settings.text("qaStopDrainUnconfirmed"), generation, instanceId, code.map(String.init) ?? "unknown", String(stdoutEOF), String(stderrEOF))
      case let .terminationUnconfirmed(generation, instanceId, pid): self.fixtureOperationMessage = String(format: self.settings.text("qaStopTerminationUnconfirmed"), generation, instanceId, pid.map(String.init) ?? "unknown")
      case nil: self.fixtureOperationMessage = self.settings.text("qaStopNoTerminal")
      }
      if let evidence = await self.fixtureManager.currentProcessEvidence() {
        self.fixtureEvidenceMessage = Self.describe(evidence)
      }
      self.fixtureOperationInProgress = false
      self.fixtureOperationTask = nil
    }
  }

  nonisolated static func describe(_ evidence: FixtureProcessEvidence) -> String {
    "Managed process · PID=\(evidence.pid.map(String.init) ?? "unknown") · termination=\(evidence.exited) · exit=\(evidence.exitCode.map(String.init) ?? "unknown") · stdoutEOF=\(evidence.stdoutEOF) · stderrEOF=\(evidence.stderrEOF) · shutdownSent=\(evidence.shutdownRequestSent ?? "none") · shutdownComplete=\(evidence.shutdownRequestReceived ?? "none")"
  }
  var activationValue: String { activationCode.joined() }
  /// A real license verifier is not implemented; activation never succeeds locally.
  func activate() -> Bool { false }
  func enterQAPreview() {
    #if DPM_QA_BUILD
    runtime.prepareQAConnectionIdentity()
    runtime.startQAFormalHTTP()
    previewUnlocked = true
    activationCompleted?()
    #endif
  }
  func requestActivation() { requestActivationWindow?() }
  func dismissActivation() { dismissActivationWindow?() }
  func refreshReadOnlyStatus() { runtime.refreshIllustratorRegistration() }
  func copy(_ value: String, message: String) { guard !value.isEmpty else { return }; NSPasteboard.general.clearContents(); NSPasteboard.general.setString(value, forType: .string); toast = message }
  func exportDiagnostics() { let panel = NSSavePanel(); panel.nameFieldStringValue = "DPM-Diagnostics.json"; guard panel.runModal() == .OK, let url = panel.url, let data = try? runtime.diagnosticsData() else { return }; try? data.write(to: url, options: .atomic) }
}

enum DPMAppQuitDecision: Equatable {
  case allow
  case allowWithDiagnostic(String)
  case cancel(String)

  var shouldTerminate: Bool {
    switch self {
    case .allow, .allowWithDiagnostic: true
    case .cancel: false
    }
  }
}

enum DPMAppQuitPolicy {
  static func decision(for result: FixtureSessionManager.TerminalResult?) -> DPMAppQuitDecision {
    guard let result else { return .allow } // Manager was never started; shutdownForAppExit closed its start gate.
    switch result {
    case .verified:
      return .allow
    case let .launchFailed(generation, instanceId):
      return .allowWithDiagnostic("launchFailed: generation=\(generation), instanceId=\(instanceId); Process.run did not create a child.")
    case let .exitedUnverified(generation, instanceId, exitCode):
      // Manager only creates this result after real termination and both EOF events.
      return .allowWithDiagnostic("exitedUnverified: generation=\(generation), instanceId=\(instanceId), exitCode=\(exitCode.map(String.init) ?? "unknown"); termination and both EOFs were observed, but verification failed.")
    case let .drainUnconfirmed(generation, instanceId, exitCode, stdoutEOF, stderrEOF):
      return .cancel("drainUnconfirmed: generation=\(generation), instanceId=\(instanceId), exitCode=\(exitCode.map(String.init) ?? "unknown"), stdoutEOF=\(stdoutEOF), stderrEOF=\(stderrEOF). A read stream is unconfirmed, so the app will stay open.")
    case let .terminationUnconfirmed(generation, instanceId, pid):
      return .cancel("terminationUnconfirmed: generation=\(generation), instanceId=\(instanceId), PID=\(pid.map(String.init) ?? "unknown"). Process termination is unconfirmed, so the app will stay open.")
    }
  }
}

enum DPMAppQuitCoordinator {
  static func shutdown(manager: FixtureSessionManager) async -> DPMAppQuitDecision {
    await shutdown(manager: manager, evidenceURL: nil)
  }

  @MainActor static func shutdown(manager: FixtureSessionManager, httpRuntime: RuntimeHostController? = nil, evidenceURL: URL?) async -> DPMAppQuitDecision {
    let productHTTPStopped = await httpRuntime?.shutdownProductHTTPForAppExit() ?? true
    if !productHTTPStopped {
      return .cancel("Product MCP child termination or stdout/stderr EOF was not confirmed; keep DPM open.")
    }
    let httpResult = await httpRuntime?.shutdownQAHTTPForAppExit()
    let result = await manager.shutdownForAppExit()
    if let evidence = await manager.currentProcessEvidence() {
      let record = "terminal=\(String(describing: result)) \(DPMAppState.describe(evidence))\n"
      NSLog("C3_C2_APP_QUIT_EVIDENCE %@", record)
      if let evidenceURL {
        do { try Data(record.utf8).write(to: evidenceURL, options: .atomic) }
        catch { NSLog("C3_C2_APP_QUIT_EVIDENCE_WRITE_FAILED %@", error.localizedDescription) }
      }
    }
    let fixtureDecision = DPMAppQuitPolicy.decision(for: result)
    if let httpResult {
      let httpDecision = DPMAppQuitPolicy.decision(for: httpResult)
      if case .cancel = httpDecision { return httpDecision }
      if case .allowWithDiagnostic = httpDecision { return httpDecision }
    }
    return fixtureDecision
  }
}

struct DPMAppQuitReplyGate {
  private(set) var isPending = false
  private(set) var completedDecision: DPMAppQuitDecision?

  mutating func begin() -> Bool {
    guard !isPending, completedDecision == nil else { return false }
    isPending = true
    return true
  }

  mutating func complete(_ decision: DPMAppQuitDecision) -> Bool {
    guard isPending, completedDecision == nil else { return false }
    isPending = false
    completedDecision = decision
    return true
  }
}

@MainActor final class DPMApplicationDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
  private weak var mainWindow: NSWindow?
  private var activationWindow: NSWindow?
  private weak var localizer: Localizer?
  private weak var state: DPMAppState?
  private var quitReplyGate = DPMAppQuitReplyGate()
  private var quitTask: Task<Void, Never>?

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.applicationIconImage = DPMAppIcon.image
  }

  func configure(localizer: Localizer, state: DPMAppState) {
    self.localizer = localizer; self.state = state
    #if DPM_PRODUCT_BUILD
    state.updates.start(preference: localizer.preference)
    #endif
    state.requestActivationWindow = { [weak self] in self?.showActivation() }
    state.dismissActivationWindow = { [weak self] in self?.closeActivation() }
    state.activationCompleted = { [weak self] in self?.closeActivation() }
    if !state.previewUnlocked { showActivation() }
  }

  func registerMainWindow(_ window: NSWindow) {
    if let existing = mainWindow, existing !== window {
      window.orderOut(nil)
      DispatchQueue.main.async { window.close() }
      existing.makeKeyAndOrderFront(nil)
      return
    }
    mainWindow = window
    window.delegate = self
    window.title = "DPM Desktop"
    for delay in [0.0, 0.25, 0.75] {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self, weak window] in
        guard self?.mainWindow === window, let window else { return }
        self?.applyStandardMainTitleVisibility(to: window)
      }
    }
    let autosaveName = "DPMDesktop.MainWindow.v3"
    if window.frameAutosaveName != autosaveName { window.setFrameAutosaveName(autosaveName) }
    if !UserDefaults.standard.bool(forKey: "dpm.mainWindow.v3.initialized") {
      window.setContentSize(NSSize(width: 960, height: 640))
      UserDefaults.standard.set(true, forKey: "dpm.mainWindow.v3.initialized")
    }
    if let state, !state.previewUnlocked { showActivation() }
  }

  private func applyStandardMainTitleVisibility(to window: NSWindow) {
    window.titleVisibility = .hidden
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    guard !flag else { return true }
    let window = mainWindow ?? sender.windows.first(where: { $0.title == "DPM Desktop" })
    sender.activate(ignoringOtherApps: true)
    window?.makeKeyAndOrderFront(nil)
    return true
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if quitReplyGate.isPending { return .terminateLater }
    if let completed = quitReplyGate.completedDecision {
      if completed.shouldTerminate { return .terminateNow }
      #if DPM_PRODUCT_BUILD
      // A previous quit can be cancelled while an original MCP call drains.
      // Recheck the child's actual state when the user tries again.
      quitReplyGate = DPMAppQuitReplyGate()
      #else
      if case let .cancel(message) = completed { presentQuitBlockedAlert(message) }
      return .terminateCancel
      #endif
    }
    guard let manager = state?.fixtureManager else {
      presentQuitBlockedAlert("The App Root Manager is not available yet; termination safety could not be checked.")
      return .terminateCancel
    }
    guard quitReplyGate.begin() else { return .terminateLater }

    // The retained task is owned by the App Delegate, not a SwiftUI View task.
    // Keeping `manager` here also preserves the Root's Manager during the async close.
    let evidenceURL = state?.fixtureQuitEvidenceURL
    let httpRuntime = state?.runtime
    quitTask = Task { [weak self, manager, httpRuntime, evidenceURL] in
      let decision = await DPMAppQuitCoordinator.shutdown(manager: manager, httpRuntime: httpRuntime, evidenceURL: evidenceURL)
      self?.finishTermination(decision, sender: sender)
    }
    return .terminateLater
  }

  private func finishTermination(_ decision: DPMAppQuitDecision, sender: NSApplication) {
    guard quitReplyGate.complete(decision) else { return }
    quitTask = nil
    switch decision {
    case .allow:
      sender.reply(toApplicationShouldTerminate: true)
    case let .allowWithDiagnostic(message):
      NSLog("DPM App Quit allowed with non-clean terminal evidence: %@", message)
      sender.reply(toApplicationShouldTerminate: true)
    case let .cancel(message):
      presentQuitBlockedAlert(message)
      sender.reply(toApplicationShouldTerminate: false)
    }
  }

  private func presentQuitBlockedAlert(_ message: String) {
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = localizer?.text("quitBlockedTitle") ?? "Quit blocked"
    alert.informativeText = localizer?.text("quitBlockedBody") ?? "The process or its output streams are not fully confirmed. Keep the app open and review the diagnostic log."
    NSLog("DPM App Quit blocked: %@", message)
    alert.addButton(withTitle: localizer?.text("quitKeepOpen") ?? "Keep DPM Open")
    if let mainWindow, mainWindow.isVisible {
      alert.beginSheetModal(for: mainWindow)
    } else {
      _ = alert.runModal()
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    guard sender === mainWindow else { return true }
    sender.orderOut(nil)
    return false
  }

  func showActivation() {
    guard let mainWindow, let localizer, let state, !state.previewUnlocked else { return }
    if let activationWindow { if activationWindow.sheetParent == nil { mainWindow.beginSheet(activationWindow) }; activationWindow.makeKeyAndOrderFront(nil); return }
    let controller = NSHostingController(rootView: ActivationView().environmentObject(localizer).environmentObject(state).environment(\.locale, localizer.effectiveLocale))
    let window = NSPanel(contentViewController: controller)
    window.styleMask = [.titled]
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.isOpaque = true
    window.backgroundColor = .windowBackgroundColor
    window.standardWindowButton(.closeButton)?.isHidden = true
    window.standardWindowButton(.miniaturizeButton)?.isHidden = true
    window.standardWindowButton(.zoomButton)?.isHidden = true
    window.contentMinSize = NSSize(width: 520, height: 336)
    window.contentMaxSize = NSSize(width: 520, height: 336)
    window.setContentSize(NSSize(width: 520, height: 336))
    window.delegate = self
    activationWindow = window
    mainWindow.beginSheet(window)
    DispatchQueue.main.async { [weak self, weak window] in self?.centerActivationSheet(window) }
  }

  private func centerActivationSheet(_ sheet: NSWindow?) {
    guard let mainWindow, let sheet else { return }
    let frame = mainWindow.frame
    sheet.setFrameOrigin(NSPoint(x: frame.midX - sheet.frame.width / 2, y: frame.midY - sheet.frame.height / 2))
  }

  func closeActivation() {
    guard let activationWindow else { return }
    mainWindow?.endSheet(activationWindow)
    activationWindow.orderOut(nil)
    self.activationWindow = nil
  }
  func windowWillClose(_ notification: Notification) {
    guard let closing = notification.object as? NSWindow, closing === activationWindow else { return }
    activationWindow = nil
  }
}

@main struct DPMDesktopApp: App {
  @NSApplicationDelegateAdaptor(DPMApplicationDelegate.self) private var appDelegate
  @StateObject private var l: Localizer
  @StateObject private var state: DPMAppState
  init() { let settings = Localizer(); _l = StateObject(wrappedValue: settings); _state = StateObject(wrappedValue: DPMAppState(settings: settings)) }
  var body: some Scene {
    WindowGroup { RootLaunchView(appDelegate: appDelegate).environmentObject(l).environmentObject(state).environment(\.locale, l.effectiveLocale).preferredColorScheme(colorScheme) }.defaultSize(width: 960, height: 640).windowResizability(.contentMinSize)
      .commands { DPMSettingsCommand(localizer: l) }
    Window(l.text("settingsWindowTitle"), id: "settings") { SettingsRoot().environmentObject(l).environmentObject(state).environment(\.locale, l.effectiveLocale).preferredColorScheme(colorScheme) }.defaultSize(width: 620, height: 420).windowResizability(.contentSize)
    Window(l.text("aboutWindowTitle"), id: "about-dpm") { AboutView().environmentObject(l).environment(\.locale, l.effectiveLocale).preferredColorScheme(colorScheme) }.defaultSize(width: 460, height: AboutView.windowHeight).windowResizability(.contentSize)
  }
  private var colorScheme: ColorScheme? { switch AppAppearance(rawValue: l.appearancePreference) ?? .system { case .light: .light; case .dark: .dark; case .system: nil } }
}

private struct DPMSettingsCommand: Commands {
  @Environment(\.openWindow) private var openWindow
  @ObservedObject var localizer: Localizer
  var body: some Commands {
    CommandGroup(replacing: .appSettings) {
      Button(localizer.text("settings")) { openWindow(id: "settings") }
        .keyboardShortcut(",", modifiers: .command)
    }
  }
}

struct RootLaunchView: View {
  let appDelegate: DPMApplicationDelegate
  @EnvironmentObject var l: Localizer; @EnvironmentObject var state: DPMAppState
  var body: some View {
    MainWindow().frame(minWidth: 820, minHeight: 560)
    .background(MainWindowConfigurator(appDelegate: appDelegate))
    .onAppear {
      #if DPM_QA_BUILD
      if !state.previewUnlocked { state.enterQAPreview() }
      #endif
      appDelegate.configure(localizer: l, state: state)
      #if DEBUG
      DispatchQueue.main.async { assert(NSApp.windows.contains(where: \.isVisible), "The launch scene must create a visible window.") }
      #endif
    }
    .task { await state.observeFixtureState() }
  }
}

struct MainWindowConfigurator: NSViewRepresentable {
  let appDelegate: DPMApplicationDelegate
  func makeNSView(context: Context) -> NSView { NSView() }
  func updateNSView(_ view: NSView, context: Context) {
    DispatchQueue.main.async { if let window = view.window { appDelegate.registerMainWindow(window) } }
  }
}

struct MainWindow: View {
  @EnvironmentObject var l: Localizer; @EnvironmentObject var state: DPMAppState
  @Environment(\.openWindow) private var openWindow
  var body: some View {
    NavigationSplitView {
      VStack(alignment: .leading, spacing: 0) {
        SidebarIdentity().padding(.horizontal, 12).padding(.top, 10).padding(.bottom, 10)
        List(selection: $state.page) {
          NavigationLink(value: MainPage.overview) { MainSidebarLabel(title: l.text("overview"), symbol: "square.grid.2x2") }
          NavigationLink(value: MainPage.connection) { MainSidebarLabel(title: l.text("connection"), symbol: "link") }
          NavigationLink(value: MainPage.diagnostics) { MainSidebarLabel(title: l.text("diagnostics"), symbol: "waveform.path") }
        }
        .listStyle(.sidebar)
        Divider()
        VStack(alignment: .leading, spacing: 3) {
          SidebarAction(title: l.text("settings"), systemImage: "gearshape") { openWindow(id: "settings") }
          SidebarAction(title: l.text("about"), systemImage: "info.circle") { openWindow(id: "about-dpm") }
          SidebarServiceStatus(runtime: state.runtime).padding(.top, 8)
        }
        .padding(.horizontal, 4)
        .padding(.vertical, 7)
      }
      .navigationTitle("DPM Desktop")
      .navigationSplitViewColumnWidth(min: 180, ideal: 200, max: 220)
      .toolbar(removing: .sidebarToggle)
    } detail: {
      DetailPage()
    }
    .navigationSplitViewStyle(.balanced)
  }
}

private struct MainSidebarLabel: View {
  let title: String
  let symbol: String
  var body: some View {
    Label {
      Text(title).font(.system(size: 13))
    } icon: {
      Image(systemName: symbol)
        .font(.system(size: 15, weight: .regular))
        .imageScale(.medium)
        .symbolRenderingMode(.monochrome)
        .frame(width: 18, height: 18)
    }
  }
}

private enum DPMVisual {
  static let pageMaxWidth: CGFloat = 640
  static let pageHorizontalInset: CGFloat = 28
  static let pageTopInset: CGFloat = 12
  static let pageBottomInset: CGFloat = 38
  static let sectionSpacing: CGFloat = 18
  static let groupRadius: CGFloat = 13
  static let rowMinHeight: CGFloat = 60
  static let rowPadding = EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)
  static let rowGap: CGFloat = 12
  static let iconSize: CGFloat = 34
  static let inputRadius: CGFloat = 9
}

private struct SidebarIdentity: View {
  @EnvironmentObject var l: Localizer
  var body: some View { HStack(spacing: 10) { Image(nsImage: DPMAppIcon.image).resizable().aspectRatio(contentMode: .fit).frame(width: 34, height: 34).clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous)); VStack(alignment: .leading, spacing: 2) { Text("DPM Desktop").font(.system(size: 13, weight: .semibold)); Text(l.text("bridgeSub")).font(.system(size: 10.5)).foregroundStyle(.secondary) } }.accessibilityElement(children: .combine) }
}

private enum DPMAppIcon {
  static let image: NSImage = {
    let candidates: [URL?] = [
      Bundle.main.url(forResource: "AppIcon", withExtension: "icns"),
      DPMResourceBundle.bundle.url(forResource: "AppIcon", withExtension: "icns")
    ]
    for candidate in candidates.compactMap({ $0 }) {
      if let image = NSImage(contentsOf: candidate) { return image }
    }
    return NSImage(size: NSSize(width: 1024, height: 1024))
  }()
}

private struct SidebarAction: View {
  let title: String; let systemImage: String; let action: () -> Void
  @State private var hovered = false
  var body: some View { Button(action: action) { HStack(spacing: 9) { Image(systemName: systemImage).font(.system(size: 13, weight: .regular)).frame(width: 18, height: 18, alignment: .center); Text(title).font(.system(size: 12)); Spacer(minLength: 0) }.padding(.horizontal, 8).frame(maxWidth: .infinity, minHeight: 30, alignment: .leading).contentShape(Rectangle()).background(hovered ? Color.primary.opacity(0.07) : .clear, in: RoundedRectangle(cornerRadius: 6)) }.buttonStyle(.plain).onHover { hovered = $0 }.accessibilityLabel(title) }
}

private struct SidebarServiceStatus: View {
  @ObservedObject var runtime: RuntimeHostController
  @EnvironmentObject var l: Localizer
  var body: some View { HStack(spacing: 7) { Circle().fill(color).frame(width: 7, height: 7); Text(label).font(.system(size: 10.5, weight: .medium)).foregroundStyle(.secondary).lineLimit(1) }.padding(.horizontal, 8).padding(.bottom, 5).accessibilityElement(children: .combine) }
  private var label: String { l.text(runtime.snapshot.state.rawValue) }
  private var color: Color { runtime.snapshot.state == .mcpVerified ? .green : runtime.snapshot.state == .failed || runtime.snapshot.state == .stopUnconfirmed ? .orange : .secondary }
}

private struct DPMPage<Content: View>: View {
  @ViewBuilder let content: () -> Content
  var body: some View { ScrollView { content().frame(maxWidth: DPMVisual.pageMaxWidth, alignment: .leading).padding(.horizontal, DPMVisual.pageHorizontalInset).padding(.top, DPMVisual.pageTopInset).padding(.bottom, DPMVisual.pageBottomInset).frame(maxWidth: .infinity) }.background(Color(nsColor: .windowBackgroundColor).opacity(0.72)) }
}

private struct DPMGroup<Content: View>: View {
  @ViewBuilder let content: () -> Content
  var body: some View { content().background(Color(nsColor: .controlBackgroundColor).opacity(0.92)).clipShape(RoundedRectangle(cornerRadius: DPMVisual.groupRadius, style: .continuous)).overlay { RoundedRectangle(cornerRadius: DPMVisual.groupRadius, style: .continuous).stroke(Color(nsColor: .separatorColor).opacity(0.42), lineWidth: 1) }.shadow(color: .black.opacity(0.035), radius: 12, y: 5) }
}

private struct DPMSectionLabel: View { let text: String; var body: some View { Text(text).font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary) } }

struct DetailPage: View {
  @EnvironmentObject var state: DPMAppState
  var body: some View { switch state.page { case .overview: OverviewView(runtime: state.runtime); case .connection: ConnectionView(runtime: state.runtime); case .diagnostics: DiagnosticsView(runtime: state.runtime) } }
}

struct OverviewView: View {
  @ObservedObject var runtime: RuntimeHostController
  @EnvironmentObject var l: Localizer; @EnvironmentObject var state: DPMAppState
  var body: some View { DPMPage { VStack(alignment: .leading, spacing: 0) { HStack(alignment: .top, spacing: 20) { VStack(alignment: .leading, spacing: 5) { Text(title).font(.system(size: 23, weight: .semibold)); Text(subtitle).font(.system(size: 13)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true); if !state.previewUnlocked { Button(l.text("activate")) { state.requestActivation() }.buttonStyle(.borderedProminent).controlSize(.small).padding(.top, 7) } }; Spacer(minLength: 12); HStack(spacing: 7) { Circle().fill(statusColor).frame(width: 8, height: 8); Text(status).font(.system(size: 12, weight: .semibold)) }.padding(.top, 5) }.padding(.bottom, 20)
      DPMSectionLabel(text: l.text("currentStatus")).padding(.bottom, 7)
      DPMGroup { VStack(spacing: 0) { OverviewStatusRow(iconText: "Ai", tint: .orange, title: "Illustrator", detail: illustratorDetail, value: illustratorValue, secondaryValue: snapshot.illustrator.isInstalled ? l.text("installed") : l.text("notDetected"), action: l.text("checkAgain")) { state.refreshReadOnlyStatus() }; Divider().padding(.leading, 60); OverviewStatusRow(iconText: "⌁", tint: .secondary, title: "MCP", detail: mcpDetail, value: mcpValue, secondaryValue: secondaryStatus, action: l.text("configure")) { state.page = .connection } } }
      #if DPM_QA_BUILD
      FixtureQAStatusView(state: state).padding(.top, 22)
      #endif
    } } }
  private var snapshot: RuntimeSnapshot { runtime.snapshot }
  private var title: String {
    #if DPM_PRODUCT_BUILD
    l.text("productTitle")
    #else
    state.previewUnlocked ? l.text("safePreviewTitle") : l.text("notActivatedTitle")
    #endif
  }
  private var subtitle: String {
    #if DPM_PRODUCT_BUILD
    if let error = LocalMCPCredentialStore.Failure(rawValue: snapshot.detail) { return l.text(error.rawValue) }
    if snapshot.credentialsNeedReconnect { return l.text("localCredentialReconnect") }
    return runtimeStatusDetail(snapshot.state, localizer: l)
    #else
    state.previewUnlocked ? runtimeStatusDetail(snapshot.state, localizer: l) : l.text("previewActivationNotice")
    #endif
  }
  private var status: String {
    #if DPM_PRODUCT_BUILD
    l.text("productMode")
    #else
    state.previewUnlocked ? l.text("safePreview") : l.text("previewOnly")
    #endif
  }
  private var statusColor: Color { .secondary }
  private var illustratorValue: String { snapshot.illustratorVersion ?? l.text("notDetected") }
  private var illustratorDetail: String { snapshot.illustratorPath ?? l.text("illustratorNotDetected") }
  private var mcpValue: String { l.text(snapshot.state.rawValue) }
  private var secondaryStatus: String {
    #if DPM_PRODUCT_BUILD
    l.text("productMode")
    #else
    l.text("safePreview")
    #endif
  }
  private var mcpDetail: String { runtimeStatusDetail(snapshot.state, localizer: l) }
}

private struct FixtureQAStatusView: View {
  @ObservedObject var state: DPMAppState
  @EnvironmentObject var l: Localizer
  private var statusLabel: String {
    let key: String
    switch state.fixtureState?.status ?? .notStarted {
    case .notStarted: key = "qaNotStarted"
    case .starting: key = "qaStarting"
    case .ready: key = "qaReady"
    case .shuttingDown: key = "qaShuttingDown"
    case .stoppedVerified: key = "qaVerified"
    case .unverified: key = "qaUnverified"
    }
    return l.text(key)
  }
  private var terminalLabel: String {
    guard let terminal = state.fixtureState?.terminal else { return l.text("qaNoTerminal") }
    return switch terminal {
    case let .verified(_, _, code): String(format: l.text("qaTerminalVerified"), code)
    case let .exitedUnverified(_, _, code): String(format: l.text("qaTerminalExitedUnverified"), code.map(String.init) ?? "unknown")
    case let .terminationUnconfirmed(_, _, pid): String(format: l.text("qaTerminalTerminationUnconfirmed"), pid.map(String.init) ?? "unknown")
    case .launchFailed(_, _): l.text("qaTerminalLaunchFailed")
    case let .drainUnconfirmed(_, _, code, out, err): String(format: l.text("qaTerminalDrainUnconfirmed"), code.map(String.init) ?? "unknown", String(out), String(err))
    }
  }

  private var statusColor: Color {
    switch state.fixtureState?.status ?? .notStarted {
    case .ready, .stoppedVerified: .green
    case .unverified: .orange
    case .starting, .shuttingDown: .blue
    case .notStarted: .secondary
    }
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(l.text("qaLifecycleTitle")).font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary)
      DPMGroup {
        VStack(alignment: .leading, spacing: 12) {
          HStack { Text(l.text("qaCurrentState")); Spacer(); Text(statusLabel).fontWeight(.semibold).foregroundStyle(statusColor) }
          HStack(alignment: .top) { Text(l.text("qaResourceCheck")); Spacer(); Text(l.text(state.fixtureResourceResult)).multilineTextAlignment(.trailing).foregroundStyle(state.fixtureResourcesValidated ? Color.secondary : Color.orange) }
          HStack { Text(l.text("qaNodeSource")); Spacer(); Text(l.text("qaExternalOnly")).foregroundStyle(.secondary) }
          if !state.fixtureResourceDetails.isEmpty {
            DisclosureGroup(l.text("qaResourceDetails")) {
              Text(state.fixtureResourceDetails).font(.system(size: 10, design: .monospaced)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 5)
            }.font(.system(size: 11))
          }
          HStack(spacing: 8) {
            Button(l.text("qaStart")) { state.startFixture() }.disabled(!state.canStartFixture)
            Button(l.text("qaStop")) { state.stopFixture() }.disabled(!state.canStopFixture)
            Button(l.text("qaCheckResources")) { state.checkFixtureResource() }
          }.buttonStyle(.bordered).controlSize(.small)
          if !state.fixtureOperationMessage.isEmpty { Text(state.fixtureOperationMessage).font(.system(size: 11)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
          DisclosureGroup(l.text("qaTerminalDiagnostics")) {
            VStack(alignment: .leading, spacing: 6) {
              Text(l.text("qaTerminalOutcome") + ": " + terminalLabel)
              if let pid = state.fixtureProcessID { Text(l.text("qaManagedPID") + " \(pid)") }
              if !state.fixtureEvidenceMessage.isEmpty { Text(state.fixtureEvidenceMessage) }
            }.font(.system(size: 10, design: .monospaced)).textSelection(.enabled).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true).padding(.top, 5)
          }.font(.system(size: 11))
          if !state.fixtureResourcesValidated { Text(l.text("qaValidateBeforeStart")).font(.system(size: 11)).foregroundStyle(.secondary) }
        }.font(.system(size: 12)).padding(14)
      }
    }
  }
}

struct OverviewStatusRow: View {
  let iconText: String; let tint: Color; let title: String; let detail: String; let value: String; let secondaryValue: String; let action: String; let perform: () -> Void
  var body: some View { HStack(spacing: DPMVisual.rowGap) { Text(iconText).font(.system(size: 13, weight: .bold)).foregroundStyle(tint == .orange ? .white : tint).frame(width: DPMVisual.iconSize, height: DPMVisual.iconSize).background(tint == .orange ? tint : Color.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 9, style: .continuous)); VStack(alignment: .leading, spacing: 3) { Text(title).font(.system(size: 13, weight: .semibold)); Text(detail).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(2) }; Spacer(minLength: 10); VStack(alignment: .trailing, spacing: 2) { Text(value).font(.system(size: 12, weight: .semibold)); Text(secondaryValue).font(.system(size: 11)).foregroundStyle(.secondary) }; Button(action, action: perform).buttonStyle(.bordered).controlSize(.small) }.padding(DPMVisual.rowPadding).frame(minHeight: DPMVisual.rowMinHeight) }
}

struct ConnectionView: View {
  @ObservedObject var runtime: RuntimeHostController
  @EnvironmentObject var l: Localizer
  @EnvironmentObject var state: DPMAppState
  @State private var tokenVisible = false
  #if DPM_PRODUCT_BUILD
  @State private var codexCLI: URL?
  @State private var confirmCodexSetup = false
  @State private var configuringCodex = false
  @State private var codexFeedback: String?
  #endif

  private var runtimeDetail: String {
    let detail = runtime.snapshot.detail
    switch detail {
    case "Authenticated MCP initialize and tools/list verified.": return l.text("productHandshakeComplete")
    case "DPM_HTTP_PORT_CONFLICT": return l.text("httpPortConflictDetail")
    case "DPM_HTTP_STOPPED": return l.text("httpStoppedIdentityDetail")
    case "DPM_HTTP_STOPPED_ON_QUIT": return l.text("httpStoppedOnQuitDetail")
    default:
      if let error = LocalMCPCredentialStore.Failure(rawValue: detail) { return l.text(error.rawValue) }
      if detail.hasPrefix("DPM_HTTP_TOKEN_UNAVAILABLE:") {
        return l.text("httpTokenStoreUnavailable") + " " + String(detail.dropFirst("DPM_HTTP_TOKEN_UNAVAILABLE:".count))
      }
      return detail.hasPrefix("D0 safe preview") ? runtimeStatusDetail(runtime.snapshot.state, localizer: l) : detail
    }
  }

  var body: some View {
    DPMPage {
      VStack(alignment: .leading, spacing: 0) {
        Text(l.text("connectMcp")).font(.title2.weight(.semibold))
        #if DPM_PRODUCT_BUILD
        Text(l.text("productConnectionLead")).font(.system(size: 13)).foregroundStyle(.secondary).padding(.top, 7).padding(.bottom, DPMVisual.sectionSpacing)
        #elseif DPM_QA_BUILD
        Text(l.text("qaHTTPConnectionLead")).font(.system(size: 13)).foregroundStyle(.secondary).padding(.top, 7).padding(.bottom, DPMVisual.sectionSpacing)
        #else
        Text(l.text("safePreviewConnectionLead")).font(.system(size: 13)).foregroundStyle(.secondary).padding(.top, 7).padding(.bottom, DPMVisual.sectionSpacing)
        #endif
        #if DPM_QA_BUILD
        Picker(l.text("httpAdapterLabel"), selection: Binding(
          get: { runtime.selectedQAHTTPAdapter },
          set: { runtime.selectQAHTTPAdapter($0) }
        )) {
          Text(l.text("httpAdapterFormalNonExecution")).tag(QAHTTPAdapterSelection.formalNonExecution)
        }.disabled(runtime.snapshot.state == .starting || runtime.snapshot.state == .httpListening || runtime.snapshot.state == .mcpVerified || runtime.snapshot.state == .stopping || runtime.snapshot.state == .stopUnconfirmed)
        #endif
        HStack(spacing: 10) {
          Text(l.text("httpStateLabel"))
          Text(l.text(runtime.snapshot.state.rawValue)).fontWeight(.semibold)
          Spacer()
          #if DPM_QA_BUILD
          Button(l.text(runtime.snapshot.state == .mcpVerified || runtime.snapshot.state == .httpListening ? "httpStop" : "httpStart")) {
            if runtime.snapshot.state == .mcpVerified || runtime.snapshot.state == .httpListening { runtime.stopQAHTTP() }
            else if runtime.selectedQAHTTPAdapter == .formalNonExecution { runtime.startQAFormalHTTP() }
            else if runtime.selectedQAHTTPAdapter == .createWorkCopyQA { runtime.startQACreateWorkCopyHTTP() }
            else { runtime.startQAHTTP() }
          }.buttonStyle(.borderedProminent).disabled(runtime.snapshot.state == .starting || runtime.snapshot.state == .stopping || runtime.snapshot.state == .stopUnconfirmed)
          #endif
          #if DPM_PRODUCT_BUILD
          Button(l.text(runtime.snapshot.state == .mcpVerified || runtime.snapshot.state == .httpListening ? "httpStop" : "originalMcpStart")) {
            if runtime.snapshot.state == .mcpVerified || runtime.snapshot.state == .httpListening { runtime.stopProductHTTP() }
            else { runtime.startProductHTTP() }
          }.buttonStyle(.borderedProminent).disabled(runtime.snapshot.state == .starting || runtime.snapshot.state == .stopping || runtime.snapshot.state == .stopUnconfirmed)
          #endif
        }.font(.system(size: 12)).padding(.bottom, 12)
        Text(runtimeDetail + (runtime.snapshot.credentialsNeedReconnect ? " " + l.text("localCredentialReconnect") : ""))
          .font(.system(size: 11)).foregroundStyle(.secondary).padding(.bottom, 12)
        DPMSectionLabel(text: l.text("connectionInfo")).padding(.bottom, 7)
        DPMGroup {
          VStack(spacing: 0) {
            ConnectionField(label: l.text("localUrl"), help: runtime.snapshot.state == .mcpVerified || runtime.snapshot.state == .httpListening ? l.text("httpURLHelp") : l.text("httpConfiguredButStopped")) {
              DPMInputRow(value: configuredURL?.absoluteString ?? l.text("notStarted")) {
                Button(l.text("copy")) { state.copy(configuredURL?.absoluteString ?? "", message: l.text("copied")) }.disabled(configuredURL == nil)
              }
            }
            Divider()
            ConnectionField(label: l.text("accessToken"), help: runtime.snapshot.accessToken == nil ? l.text("httpTokenUnavailable") : l.text("httpTokenHelp")) {
              DPMInputRow(value: runtime.snapshot.accessToken.map { tokenVisible ? "Bearer \($0)" : String(repeating: "•", count: 12) } ?? l.text("httpTokenUnavailable")) {
                if runtime.snapshot.accessToken != nil { Button(tokenVisible ? l.text("hide") : l.text("show")) { tokenVisible.toggle() } }
                Button(l.text("copy")) {
                  if let token = runtime.snapshot.accessToken {
                    state.copy("Bearer \(token)", message: l.text("copied"))
                  }
                }
                .contextMenu {
                  if let token = runtime.snapshot.accessToken {
                    Button(l.text("copyRawToken")) { state.copy(token, message: l.text("copied")) }
                  }
                }
                .disabled(runtime.snapshot.accessToken == nil)
              }
            }
            #if DPM_PRODUCT_BUILD
            Divider()
            ConnectionField(label: "\(l.text("codexSetupTitle")) (\(CodexConnectionSetup.server))", help: l.text(codexCLI == nil ? "codexSetupNotInstalled" : "codexSetupHelp")) {
              Button(l.text("codexSetupButton")) { confirmCodexSetup = true }
                .disabled(codexCLI == nil || runtime.snapshot.state != .mcpVerified || configuringCodex)
              if let codexFeedback {
                Text(l.text(codexFeedback)).font(.system(size: 11)).foregroundStyle(.secondary).padding(.top, 5)
              }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            #endif
            if let count = runtime.snapshot.toolCount {
              Divider()
              ConnectionField(label: l.text("mcpHandshake"), help: l.text("mcpVerifiedHelp")) {
                Text(l.text("mcpToolsFound") + ": \(count)").font(.system(size: 12, weight: .medium)).frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
              }
            }
          }
        }
      }
    }
    #if DPM_PRODUCT_BUILD
    .onAppear { codexCLI = CodexConnectionSetup.detect() }
    .confirmationDialog(l.text("codexSetupTitle"), isPresented: $confirmCodexSetup, titleVisibility: .visible) {
      Button(l.text("codexSetupTitle")) { configureCodex() }
      Button(l.text("codexSetupCancel"), role: .cancel) {}
    } message: {
      Text(l.text("codexSetupConfirm"))
    }
    #endif
  }

  #if DPM_PRODUCT_BUILD
  private func configureCodex() {
    guard !configuringCodex, runtime.snapshot.state == .mcpVerified,
          let cli = codexCLI, let url = configuredURL, let token = runtime.snapshot.accessToken else { return }
    configuringCodex = true
    codexFeedback = nil
    Task {
      let result = await Task.detached { CodexConnectionSetup.configure(cli: cli, url: url, token: token) }.value
      configuringCodex = false
      codexFeedback = switch result {
      case .configured: "codexSetupAdded"
      case .alreadyConfigured: "codexSetupReused"
      case .conflict: "codexSetupConflict"
      case .unreadable: "codexSetupUnreadable"
      case .unsupported: "codexSetupUnsupported"
      case .credentialFailed: "codexSetupCredentialFailed"
      case .addFailed: "codexSetupAddFailed"
      case .verificationFailed: "codexSetupVerificationFailed"
      }
    }
  }
  #endif

  private var configuredURL: URL? {
    #if DPM_QA_BUILD
    runtime.snapshot.url ?? runtime.selectedQAHTTPURL
    #elseif DPM_PRODUCT_BUILD
    runtime.snapshot.url ?? RuntimeHostController.productURL
    #else
    runtime.snapshot.url
    #endif
  }
}

private struct ConnectionField<Content: View>: View { let label: String; let help: String; @ViewBuilder let content: () -> Content; var body: some View { VStack(alignment: .leading, spacing: 0) { Text(label).font(.system(size: 12, weight: .semibold)); Text(help).font(.system(size: 11)).foregroundStyle(.secondary).padding(.top, 4).padding(.bottom, 9); content() }.padding(15) } }

private struct DPMInputRow<Actions: View>: View { let value: String; @ViewBuilder let actions: () -> Actions; var body: some View { HStack(spacing: 0) { Text(value).font(.system(size: 11, design: .monospaced)).foregroundStyle(.primary).lineLimit(1).textSelection(.enabled).padding(.horizontal, 11).frame(maxWidth: .infinity, minHeight: 36, alignment: .leading); Divider().frame(height: 22); HStack(spacing: 8) { actions() }.padding(.horizontal, 10) }.background(Color(nsColor: .textBackgroundColor).opacity(0.72)).clipShape(RoundedRectangle(cornerRadius: DPMVisual.inputRadius, style: .continuous)).overlay { RoundedRectangle(cornerRadius: DPMVisual.inputRadius, style: .continuous).stroke(Color(nsColor: .separatorColor).opacity(0.55), lineWidth: 1) }.buttonStyle(.plain).font(.system(size: 11, weight: .semibold)) } }

struct DiagnosticsView: View {
  @ObservedObject var runtime: RuntimeHostController
  @EnvironmentObject var l: Localizer
  @EnvironmentObject var state: DPMAppState

  var body: some View {
    DPMPage {
      VStack(alignment: .leading, spacing: 0) {
        Text(l.text("diagnostics")).font(.title2.weight(.semibold))
        Text(l.text("diagnosticsLead")).font(.system(size: 13)).foregroundStyle(.secondary).padding(.top, 7).padding(.bottom, DPMVisual.sectionSpacing)
        DPMSectionLabel(text: l.text("runtimeStatus")).padding(.bottom, 7)
        DPMGroup {
          VStack(spacing: 0) {
            DiagnosticRow(title: l.text("dpmRuntime"), detail: runtime.snapshot.detail, value: l.text(runtime.snapshot.state.rawValue))
            Divider()
            #if DPM_PRODUCT_BUILD
            DiagnosticRow(title: l.text("bridgeSub"), detail: l.text("productBridgeDetail"), value: l.text("productMode"))
            #else
            DiagnosticRow(title: l.text("bridgeSub"), detail: l.text("bridgeSub"), value: l.text("disabledInPreview"))
            #endif
            Divider()
            DiagnosticRow(title: l.text("illustratorLabel"), detail: runtime.snapshot.illustratorPath ?? l.text("illustratorNotDetected"), value: runtime.snapshot.illustratorVersion ?? l.text("notDetected"))
            Divider()
            DiagnosticRow(title: "MCP", detail: runtime.snapshot.detail, value: l.text(runtime.snapshot.state.rawValue))
          }
        }
        HStack(spacing: 8) {
          Button(l.text("checkAgain")) { state.refreshReadOnlyStatus() }
          Button(l.text("export")) { state.exportDiagnostics() }
        }.buttonStyle(.bordered).controlSize(.small).padding(.top, 13)
        DPMGroup {
          DisclosureGroup(l.text("technicalDetails")) {
            VStack(alignment: .leading, spacing: 8) {
              #if DPM_PRODUCT_BUILD
              LabeledContent("Runtime", value: "Original MCP v\(Bundle.main.object(forInfoDictionaryKey: "DPMRuntimeVersion") as? String ?? "unknown")")
              #else
              LabeledContent("Runtime", value: "97-tool QA · tracked read")
              #endif
              LabeledContent("Node PID", value: runtime.lastNodePID.map(String.init) ?? "NOT_OBSERVED")
              LabeledContent("Runtime instance", value: runtime.runtimeInstanceID ?? "NOT_OBSERVED")
              LabeledContent("HTTP", value: runtime.snapshot.url?.absoluteString ?? "NOT_OBSERVED")
              LabeledContent("Latest event", value: (runtime.diagnostics()["toolError"] as? String) ?? "NOT_OBSERVED")
              #if DPM_PRODUCT_BUILD
              LabeledContent(l.text("dpmRevision"), value: "DPM Desktop")
              #else
              LabeledContent(l.text("dpmRevision"), value: "REAL-MCP-INTEGRATION-QA")
              #endif
              LabeledContent(l.text("runtimeStatus"), value: l.text(runtime.snapshot.state.rawValue))
            }.font(.system(size: 10.5)).foregroundStyle(.secondary).padding(.top, 10)
          }.font(.system(size: 11, weight: .semibold)).padding(.horizontal, 13).padding(.vertical, 12)
        }.padding(.top, 13)
      }
    }
  }
}

private struct DiagnosticRow: View { let title: String; let detail: String; let value: String; var body: some View { HStack(spacing: 12) { VStack(alignment: .leading, spacing: 3) { Text(title).font(.system(size: 13, weight: .semibold)); Text(detail).font(.system(size: 11)).foregroundStyle(.secondary) }; Spacer(); Text(value).font(.system(size: 12, weight: .semibold)).multilineTextAlignment(.trailing) }.padding(DPMVisual.rowPadding).frame(maxWidth: .infinity, minHeight: DPMVisual.rowMinHeight) } }

struct SettingsRoot: View {
  @EnvironmentObject var l: Localizer; @EnvironmentObject var state: DPMAppState

  var body: some View {
    NavigationSplitView {
      List(selection: $l.settingsPage) {
        Label(l.text("general"), systemImage: "gearshape").tag(SettingsPage.general)
        Label(l.text("license"), systemImage: "checkmark.seal").tag(SettingsPage.license)
        #if DPM_PRODUCT_BUILD
        Label(l.text("updates"), systemImage: "arrow.trianglehead.clockwise").tag(SettingsPage.updates)
        #endif
      }
      .listStyle(.sidebar)
      .scrollContentBackground(.hidden)
      .background(.thinMaterial)
      .tint(Color.accentColor.opacity(0.78))
      .navigationSplitViewColumnWidth(min: 150, ideal: 165, max: 185)
      .toolbar(removing: .sidebarToggle)
    } detail: {
      SettingsDetailShell(page: l.settingsPage)
        .background(Color(nsColor: .windowBackgroundColor))
    }
    .navigationSplitViewStyle(.balanced)
    .navigationTitle(l.text("settingsWindowTitle"))
    .toolbar(removing: .title)
    .background(Color(nsColor: .windowBackgroundColor))

  }
}

private struct SettingsDetailShell: View {
  @EnvironmentObject var state: DPMAppState
  let page: SettingsPage
  var body: some View {
    ZStack(alignment: .topLeading) {
      switch page {
      case .general: SettingsGeneralView()
      case .license: SettingsLicenseView()
      #if DPM_PRODUCT_BUILD
      case .updates: SettingsUpdatesView(updates: state.updates)
      #endif
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

#if DPM_PRODUCT_BUILD
private struct SettingsUpdatesView: View {
  @EnvironmentObject var l: Localizer
  @ObservedObject var updates: SparkleUpdates

  var body: some View {
    DPMGroup {
      VStack(spacing: 0) {
        DPMCompactSettingsRow(title: l.text("automaticallyCheckForUpdates"), helper: nil) {
          Toggle(l.text("automaticallyCheckForUpdates"), isOn: Binding(
            get: { updates.automaticallyChecks },
            set: { updates.setAutomaticallyChecks($0) }
          )).labelsHidden()
        }
        Divider().padding(.leading, 14)
        DPMCompactSettingsRow(title: l.text("updates"), helper: nil) {
          Button(l.text("checkForUpdates")) {
            guard !updates.check(preference: l.preference) else { return }
            let alert = NSAlert()
            alert.messageText = l.text("updateLanguageRestartTitle")
            alert.informativeText = l.text("updateLanguageRestartDetail")
            alert.addButton(withTitle: l.text("updateOK"))
            alert.runModal()
          }
          .buttonStyle(.borderedProminent)
          .disabled(!updates.canCheck)
        }
      }
    }
    .frame(maxWidth: 470, alignment: .topLeading)
    .padding(.horizontal, 22)
    .padding(.top, 18)
  }
}
#endif

private struct SettingsGeneralView: View {
  @EnvironmentObject var l: Localizer; @EnvironmentObject var state: DPMAppState
  var body: some View {
    DPMGroup {
      VStack(spacing: 0) {
        DPMCompactSettingsRow(title: l.text("language"), helper: l.text("languageHelp")) { Picker("", selection: $l.preference) { Text(l.text("followSystem")).tag(AppLanguage.system.rawValue); Text(l.text("languageChinese")).tag(AppLanguage.chinese.rawValue); Text(l.text("languageEnglish")).tag(AppLanguage.english.rawValue) }.labelsHidden().accessibilityLabel(l.text("language")).frame(width: 132) }
        Divider().padding(.leading, 14)
        DPMCompactSettingsRow(title: l.text("appearanceMode"), helper: l.text("appearanceHelp")) { Picker("", selection: $l.appearancePreference) { Text(l.text("followSystem")).tag(AppAppearance.system.rawValue); Text(l.text("light")).tag(AppAppearance.light.rawValue); Text(l.text("dark")).tag(AppAppearance.dark.rawValue) }.labelsHidden().accessibilityLabel(l.text("appearanceMode")).frame(width: 132) }
        Divider().padding(.leading, 14)
        #if DPM_PRODUCT_BUILD
        LoginItemSettingsRow()
        #else
        DPMCompactSettingsRow(title: l.text("openAtLogin"), helper: l.text("openAtLoginUnavailable")) { Toggle("", isOn: .constant(false)).labelsHidden().accessibilityLabel(l.text("openAtLogin")).accessibilityHint(l.text("openAtLoginUnavailable")).disabled(true) }
        #endif
        Divider().padding(.leading, 14)
        #if DPM_PRODUCT_BUILD
        DPMCompactSettingsRow(title: l.text("autoStart"), helper: l.text("productAutoStartInfo")) {
          Toggle("", isOn: .constant(true)).labelsHidden().accessibilityLabel(l.text("autoStart"))
            .accessibilityHint(l.text("productAutoStartInfo")).disabled(true)
        }
        #else
        DPMCompactSettingsRow(title: l.text("autoStart"), helper: l.text("disabledInPreview")) { Toggle("", isOn: .constant(false)).labelsHidden().accessibilityLabel(l.text("autoStart")).accessibilityHint(l.text("disabledInPreview")).disabled(true) }
        #endif
      }
    }
    .frame(maxWidth: 470, alignment: .topLeading)
    .padding(.horizontal, 22)
    .padding(.top, 18)
  }
}

#if DPM_PRODUCT_BUILD
private struct LoginItemSettingsRow: View {
  @EnvironmentObject var l: Localizer
  @State private var status: SMAppService.Status = .notRegistered
  @State private var errorMessage: String?

  var body: some View {
    DPMCompactSettingsRow(
      title: l.text("openAtLogin"),
      helper: status == .requiresApproval ? l.text("openAtLoginRequiresApproval") : nil
    ) {
      HStack(spacing: 8) {
        if status == .requiresApproval {
          Button(l.text("openAtLoginCancelRegistration")) { setEnabled(false) }
        }
        Toggle(l.text("openAtLogin"), isOn: Binding(
          get: { status == .enabled },
          set: { setEnabled($0) }
        )).labelsHidden()
      }
    }
    .onAppear { refresh() }
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in refresh() }
    .alert(l.text("openAtLogin"), isPresented: Binding(
      get: { errorMessage != nil },
      set: { if !$0 { errorMessage = nil } }
    )) {
      Button(l.text("updateOK"), role: .cancel) { errorMessage = nil }
    } message: {
      Text(errorMessage ?? "")
    }
  }

  private func refresh() {
    status = SMAppService.mainApp.status
  }

  private func setEnabled(_ enabled: Bool) {
    let service = SMAppService.mainApp
    defer { refresh() }
    do {
      if enabled {
        try service.register()
      } else {
        try service.unregister()
      }
    } catch {
      errorMessage = error.localizedDescription
    }
  }
}
#endif

private struct DPMSettingsRow<Control: View>: View {
  let title: String; let helper: String?; @ViewBuilder let control: () -> Control
  var body: some View { HStack(alignment: .center, spacing: 18) { VStack(alignment: .leading, spacing: 4) { Text(title).font(.system(size: 13, weight: .medium)); if let helper { Text(helper).font(.system(size: 11)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) } }; Spacer(minLength: 12); control() }.padding(.horizontal, 14).padding(.vertical, 12).frame(maxWidth: .infinity, minHeight: 58) }
}

private struct DPMCompactSettingsRow<Control: View>: View {
  let title: String; let helper: String?; @ViewBuilder let control: () -> Control
  var body: some View { HStack(alignment: .center, spacing: 18) { VStack(alignment: .leading, spacing: 3) { Text(title).font(.system(size: 13, weight: .medium)); if let helper { Text(helper).font(.system(size: 11)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) } }; Spacer(minLength: 12); control() }.padding(.horizontal, 14).padding(.vertical, 8).frame(maxWidth: .infinity, minHeight: 46) }
}

private struct SettingsLicenseView: View {
  @EnvironmentObject var l: Localizer; @EnvironmentObject var state: DPMAppState
  var body: some View {
    DPMGroup {
      VStack(spacing: 0) {
        #if DPM_PRODUCT_BUILD
        DPMCompactSettingsRow(title: l.text("activationStatus"), helper: l.text("productCandidateStatus")) { Text(l.text("productMode")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.secondary) }
        #else
        DPMCompactSettingsRow(title: l.text("activationStatus"), helper: l.text("previewOnlyLicense")) { Text(state.previewUnlocked ? l.text("previewEnabled") : l.text("notStarted")).font(.system(size: 12, weight: .semibold)).foregroundStyle(state.previewUnlocked ? Color.green : Color.secondary) }
        #endif
        Divider().padding(.leading, 14)
        #if DPM_PRODUCT_BUILD
        DPMCompactSettingsRow(title: l.text("previewMode"), helper: nil) { Text(l.text("productMode")).font(.system(size: 12, weight: .medium)) }
        #else
        DPMCompactSettingsRow(title: l.text("previewMode"), helper: nil) { Text(l.text("d0SafePreview")).font(.system(size: 12, weight: .medium, design: .monospaced)).textSelection(.enabled) }
        #endif
        if !state.previewUnlocked {
          Divider().padding(.leading, 14)
          HStack { Button(l.text("activate")) { state.requestActivation() }.buttonStyle(.borderedProminent); Spacer() }.padding(.horizontal, 14).padding(.vertical, 6)
        }
      }
    }
    .frame(maxWidth: 470, alignment: .topLeading)
    .padding(.horizontal, 22)
    .padding(.top, 18)
  }
}

struct AboutView: View {
  @EnvironmentObject var l: Localizer
  static var windowHeight: CGFloat {
    #if DPM_PRODUCT_BUILD
    404
    #else
    346
    #endif
  }

  var body: some View {
    VStack(spacing: 14) {
      Image(nsImage: DPMAppIcon.image).resizable().aspectRatio(contentMode: .fit)
        .frame(width: 52, height: 52).clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
      Text("DPM Desktop").font(.title2.weight(.semibold))
      Text(l.text("aboutDesc")).font(.system(size: 12)).multilineTextAlignment(.center)
        .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      DPMGroup {
        VStack(spacing: 0) {
          DPMSettingsRow(title: l.text("appVersion"), helper: nil) {
            Text(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.1.0")
          }
          Divider().padding(.leading, 14)
          DPMSettingsRow(title: l.text("build"), helper: nil) {
            Text(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "—")
          }
          Divider().padding(.leading, 14)
          DPMSettingsRow(title: l.text("runtimeRelease"), helper: nil) {
            Text(Bundle.main.object(forInfoDictionaryKey: "DPMRuntimeVersion") as? String ?? "—")
          }
          #if DPM_PRODUCT_BUILD
          Divider().padding(.leading, 14)
          DPMSettingsRow(title: l.text("author"), helper: nil) {
            Link("BlahBlahBlahBB", destination: URL(string: "https://github.com/BlahBlahBlahBB/Codex-Monitor")!)
              .foregroundStyle(.blue)
          }
          #endif
        }.font(.system(size: 11))
      }
    }
    .padding(26)
    .frame(width: 460, height: Self.windowHeight)
    .background(Color(nsColor: .windowBackgroundColor))
  }
}

struct ActivationView: View {
  @EnvironmentObject var l: Localizer; @EnvironmentObject var state: DPMAppState
  var body: some View {
    ZStack(alignment: .topLeading) {
      Text(l.text("activateTitle"))
        .font(.system(size: 24, weight: .semibold))
        .foregroundStyle(Color.accentColor)
        .frame(width: ActivationGeometry.modalSize.width)
        .position(x: ActivationGeometry.modalSize.width / 2, y: ActivationGeometry.y(ActivationGeometry.title.y))

      ActivationContentPanel()
        .frame(width: ActivationGeometry.polishedPanelSize.width, height: ActivationGeometry.polishedPanelSize.height)
        .position(
          x: ActivationGeometry.modalSize.width / 2,
          y: ActivationGeometry.polishedPanelTop + ActivationGeometry.polishedPanelSize.height / 2
        )

      VStack(spacing: 2) {
        Button { _ = state.activate() } label: {
          Text(l.text("activate"))
            .font(.system(size: 13, weight: .semibold))
            .frame(width: 172, height: 26)
        }
        .buttonStyle(.borderedProminent)
        .disabled(true)
        #if DPM_QA_BUILD
        Button(l.text("enterQAPreview")) { state.enterQAPreview() }
          .buttonStyle(.link)
          .font(.system(size: 11, weight: .medium))
        #endif
      }
      .position(x: ActivationGeometry.modalSize.width / 2, y: 298)
    }
    .frame(width: ActivationGeometry.modalSize.width, height: ActivationGeometry.modalSize.height)
    .overlay(alignment: .topTrailing) {
      Button { state.dismissActivation() } label: { Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).frame(width: 24, height: 24) }
        .buttonStyle(.borderless)
        .keyboardShortcut(.cancelAction)
        .help(l.text("closeActivation"))
        .accessibilityLabel(l.text("closeActivation"))
        .padding(13)
    }
    .background(Color(nsColor: .windowBackgroundColor))
  }
}

private struct ActivationContentPanel: View {
  @EnvironmentObject var l: Localizer; @EnvironmentObject var state: DPMAppState

  private let panelWidth = ActivationGeometry.polishedPanelSize.width

  var body: some View {
    ZStack(alignment: .topLeading) {
      Text(l.text("deviceCode"))
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(.secondary)
        .frame(width: panelWidth)
        .position(x: panelWidth / 2, y: 22)

      Text(l.text("deviceCodeUnavailable"))
        .font(.system(size: 13, weight: .semibold, design: .monospaced))
        .frame(width: panelWidth)
        .position(x: panelWidth / 2, y: 46)

      Text(l.text("deviceActivationNotice"))
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(.secondary)
        .frame(width: panelWidth)
        .position(x: panelWidth / 2, y: 69)

      Text(l.text("enterCode"))
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(.secondary)
        .frame(width: panelWidth)
        .position(x: panelWidth / 2, y: 96)

      ActivationCodeInput(characters: $state.activationCode)
        .frame(width: ActivationGeometry.polishedInputSize.width, height: ActivationGeometry.polishedInputSize.height)
        .position(
          x: panelWidth / 2,
          y: 142
        )
    }
    .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    .accessibilityElement(children: .contain)
  }
}
