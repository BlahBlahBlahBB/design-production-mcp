import Foundation
import Security
import Darwin
import Dispatch

public enum RuntimeState: String, Sendable { case starting = "RUNTIME_STARTING", ready = "RUNTIME_READY", failed = "RUNTIME_FAILED", timedOut = "RUNTIME_TIMED_OUT", exitedEarly = "RUNTIME_EXITED_EARLY", stopped = "RUNTIME_STOPPED" }

public struct RuntimeSnapshot: Sendable, Equatable {
  public var state: RuntimeState
  public var url: URL?
  public var accessToken: String?
  public var toolCount: Int?
  public var illustratorVersion: String?
  public var detail: String?
  public init(state: RuntimeState, url: URL? = nil, accessToken: String? = nil, toolCount: Int? = nil, illustratorVersion: String? = nil, detail: String? = nil) { self.state = state; self.url = url; self.accessToken = accessToken; self.toolCount = toolCount; self.illustratorVersion = illustratorVersion; self.detail = detail }
}

public enum HTTPMCPConnectionIdentity {
  /// Reserved by DPM Desktop for its local QA HTTP server. A conflict is an error;
  /// callers must not fall back to an ephemeral port.
  public static let qaPort = 43_127
  /// Formal adapter QA integration is isolated from the regular QA fixture port.
  public static let qaFormalPort = 43_128
  /// Isolated one-tool QA launcher; it never shares the formal hard-deny port.
  public static let qaDocumentInfoPort = 43_129
  public static let host = "127.0.0.1"
  public static var qaURL: URL { URL(string: "http://\(host):\(qaPort)/mcp")! }
  public static var qaFormalURL: URL { URL(string: "http://\(host):\(qaFormalPort)/mcp")! }
  public static var qaDocumentInfoURL: URL { URL(string: "http://\(host):\(qaDocumentInfoPort)/mcp")! }
}

public enum RuntimeHostError: Error, LocalizedError { case invalidArguments(String), nodeNotFound, entrypointNotFound(String), childExitedEarly(Int32), readinessTimedOut, invalidMcpResponse(String), verificationFailed(String)
  public var errorDescription: String? { switch self { case .invalidArguments(let m), .entrypointNotFound(let m), .invalidMcpResponse(let m), .verificationFailed(let m): return m; case .nodeNotFound: return "Unable to resolve the current Node executable from PATH."; case .childExitedEarly(let s): return "The Node runtime exited before readiness (status \(s))."; case .readinessTimedOut: return "The Node runtime did not become MCP-ready before the bounded timeout." } }
}

public struct HostConfiguration: Sendable {
  public let nodeExecutable: String; public let entrypoint: String; public let readinessTimeout: TimeInterval; public let port: Int?
  public init(nodeExecutable: String, entrypoint: String, readinessTimeout: TimeInterval = 15, port: Int? = nil) { self.nodeExecutable = nodeExecutable; self.entrypoint = entrypoint; self.readinessTimeout = readinessTimeout; self.port = port }
  public static func from(arguments: [String], environment: [String: String] = ProcessInfo.processInfo.environment, cwd: String = FileManager.default.currentDirectoryPath) throws -> HostConfiguration {
    var node = environment["DPM_RUNTIME_HOST_NODE"], entrypoint = environment["DPM_RUNTIME_HOST_ENTRYPOINT"], timeout = 15.0, port: Int?; var index = 0
    while index < arguments.count { let argument = arguments[index]; guard ["--node", "--entrypoint", "--timeout-seconds", "--port"].contains(argument), index + 1 < arguments.count else { throw RuntimeHostError.invalidArguments("Usage: dpm-runtime-host [--node PATH] [--entrypoint PATH] [--timeout-seconds NUMBER] [--port PORT]") }; index += 1; switch argument { case "--node": node = arguments[index]; case "--entrypoint": entrypoint = arguments[index]; case "--timeout-seconds": guard let v = TimeInterval(arguments[index]), v > 0, v <= 120 else { throw RuntimeHostError.invalidArguments("--timeout-seconds must be greater than 0 and no more than 120.") }; timeout = v; case "--port": guard let v = Int(arguments[index]), (1...65_535).contains(v) else { throw RuntimeHostError.invalidArguments("--port must be an integer from 1 through 65535.") }; port = v; default: break }; index += 1 }
    let resolvedNode = try node ?? resolveNode(environment: environment); let resolvedEntrypoint = entrypoint ?? defaultEntrypoint(cwd: cwd)
    guard FileManager.default.isExecutableFile(atPath: resolvedNode) else { throw RuntimeHostError.nodeNotFound }; guard FileManager.default.fileExists(atPath: resolvedEntrypoint) else { throw RuntimeHostError.entrypointNotFound("Compiled HTTP MCP entrypoint not found at \(resolvedEntrypoint). Run npm run build first.") }
    return HostConfiguration(nodeExecutable: resolvedNode, entrypoint: resolvedEntrypoint, readinessTimeout: timeout, port: port)
  }
  private static func resolveNode(environment: [String: String]) throws -> String { for dir in (environment["PATH"] ?? "").split(separator: ":") { let candidate = String(dir) + "/node"; if FileManager.default.isExecutableFile(atPath: candidate) { return candidate } }; throw RuntimeHostError.nodeNotFound }
  private static func defaultEntrypoint(cwd: String) -> String {
    let candidate = URL(fileURLWithPath: cwd).appendingPathComponent("dist/src/mcp/http.js")
    #if DPM_PRODUCT_BUILD
    return candidate.path
    #else
    if FileManager.default.fileExists(atPath: candidate.path) { return candidate.path }
    return URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("../../dist/src/mcp/http.js").standardizedFileURL.path
    #endif
  }
}

public enum TokenGenerator { public static func generate() throws -> String { var bytes = [UInt8](repeating: 0, count: 48); guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw RuntimeHostError.verificationFailed("Secure token generation failed.") }; return Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") } }
public enum LoopbackPortSelector { public static func selectAvailablePort() throws -> Int { let fd = socket(AF_INET, SOCK_STREAM, 0); guard fd >= 0 else { throw RuntimeHostError.verificationFailed("Unable to create a loopback port-selection socket.") }; defer { close(fd) }; var a = sockaddr_in(); a.sin_len = UInt8(MemoryLayout<sockaddr_in>.size); a.sin_family = sa_family_t(AF_INET); a.sin_port = in_port_t(0).bigEndian; a.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1")); let bound = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }; guard bound == 0 else { throw RuntimeHostError.verificationFailed("Unable to reserve an available loopback port.") }; var selected = sockaddr_in(), length = socklen_t(MemoryLayout<sockaddr_in>.size); let read = withUnsafeMutablePointer(to: &selected) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) } }; guard read == 0 else { throw RuntimeHostError.verificationFailed("Unable to determine the selected loopback port.") }; return Int(UInt16(bigEndian: selected.sin_port)) } }

final class OutputCollector: @unchecked Sendable { private let lock = NSLock(); private var text = ""; private let maximumCharacters = 32_768; func append(_ data: Data) { guard let fragment = String(data: data, encoding: .utf8) else { return }; lock.lock(); defer { lock.unlock() }; text = String((text + fragment).suffix(maximumCharacters)) } }
final class NodeRuntime: @unchecked Sendable {
  private let process = Process(), stdout = Pipe(), stderr = Pipe(), output = OutputCollector(); private let lock = NSLock(); private var stopping = false
  init(configuration: HostConfiguration, token: String, port: Int) { stdout.fileHandleForReading.readabilityHandler = { [output] handle in output.append(handle.availableData) }; stderr.fileHandleForReading.readabilityHandler = { [output] handle in output.append(handle.availableData) }; var environment = ProcessInfo.processInfo.environment; environment["DPM_MCP_ACCESS_TOKEN"] = token; environment["DPM_MCP_HTTP_PORT"] = String(port); process.executableURL = URL(fileURLWithPath: configuration.nodeExecutable); process.arguments = [configuration.entrypoint]; process.environment = environment; process.standardOutput = stdout; process.standardError = stderr }
  func start() throws { try process.run() }; var isRunning: Bool { process.isRunning }; var terminationStatus: Int32 { process.terminationStatus }
  // Called on the controller's actor; return only after an observed exit or a bounded timeout.
  func stop() -> Bool {
    lock.lock(); let shouldStop = !stopping; stopping = true; lock.unlock()
    guard shouldStop else { return !process.isRunning }
    guard process.isRunning else { return true }
    process.terminate()
    for _ in 0..<20 where process.isRunning { Thread.sleep(forTimeInterval: 0.1) }
    if process.isRunning { _ = kill(process.processIdentifier, SIGKILL) }
    for _ in 0..<20 where process.isRunning { Thread.sleep(forTimeInterval: 0.1) }
    return !process.isRunning
  }
}

struct McpSession { let url: URL; let sessionId: String }
enum McpProbe {
  static func initialize(url: URL, token: String) async throws -> McpSession { let body: [String: Any] = ["jsonrpc": "2.0", "id": 1, "method": "initialize", "params": ["protocolVersion": "2025-06-18", "capabilities": [:], "clientInfo": ["name": "dpm-runtime-host", "version": "0.1.0"]]]; let (_, response) = try await request(url: url, token: token, body: body, sessionId: nil); guard let id = response.value(forHTTPHeaderField: "mcp-session-id"), !id.isEmpty else { throw RuntimeHostError.invalidMcpResponse("Authenticated MCP initialization did not return a session ID.") }; return McpSession(url: url, sessionId: id) }
  static func toolsList(_ s: McpSession, token: String) async throws -> Int { let (data, _) = try await request(url: s.url, token: token, body: ["jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": [:]], sessionId: s.sessionId); guard let result = try object(data)["result"] as? [String: Any], let tools = result["tools"] as? [[String: Any]] else { throw RuntimeHostError.invalidMcpResponse("MCP tools/list response was malformed.") }; return tools.count }
  static func illustratorStatus(_ s: McpSession, token: String) async throws -> String { let (data, _) = try await request(url: s.url, token: token, body: ["jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": ["name": "illustrator_status", "arguments": [:]]], sessionId: s.sessionId); let value = String(data: data, encoding: .utf8) ?? ""; guard let range = value.range(of: "[0-9]+\\.[0-9]+\\.[0-9]+", options: .regularExpression) else { throw RuntimeHostError.invalidMcpResponse("illustrator_status did not return an Illustrator version.") }; return String(value[range]) }
  private static func request(url: URL, token: String, body: [String: Any], sessionId: String?) async throws -> (Data, HTTPURLResponse) { var request = URLRequest(url: url); request.httpMethod = "POST"; request.timeoutInterval = 1; request.setValue("application/json", forHTTPHeaderField: "content-type"); request.setValue("application/json, text/event-stream", forHTTPHeaderField: "accept"); request.setValue("2025-06-18", forHTTPHeaderField: "mcp-protocol-version"); request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization"); if let sessionId { request.setValue(sessionId, forHTTPHeaderField: "mcp-session-id") }; request.httpBody = try JSONSerialization.data(withJSONObject: body); let (data, response) = try await URLSession.shared.data(for: request); guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else { throw RuntimeHostError.invalidMcpResponse("Authenticated MCP request did not return success.") }; return (data, http) }
  private static func object(_ data: Data) throws -> [String: Any] { if let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { return result }; let text = String(data: data, encoding: .utf8) ?? ""; let payload = text.split(separator: "\n").compactMap { $0.hasPrefix("data:") ? $0.dropFirst(5).trimmingCharacters(in: .whitespaces) : nil }.joined(); guard let result = try JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any] else { throw RuntimeHostError.invalidMcpResponse("MCP response was not a JSON object.") }; return result }
}

@MainActor public final class RuntimeHostController: ObservableObject {
  @Published public private(set) var snapshot = RuntimeSnapshot(state: .stopped); private var runtime: NodeRuntime?
  public init() {}
  public func start(configuration: HostConfiguration) async { guard stop() else { return }; snapshot = RuntimeSnapshot(state: .starting); do { let token = try TokenGenerator.generate(), port = try configuration.port ?? LoopbackPortSelector.selectAvailablePort(), child = NodeRuntime(configuration: configuration, token: token, port: port); runtime = child; try child.start(); let url = URL(string: "http://127.0.0.1:\(port)/mcp")!, deadline = Date().addingTimeInterval(configuration.readinessTimeout); var session: McpSession?; while Date() < deadline { if !child.isRunning { throw RuntimeHostError.childExitedEarly(child.terminationStatus) }; if let candidate = try? await McpProbe.initialize(url: url, token: token) { session = candidate; break }; try await Task.sleep(for: .milliseconds(100)) }; guard let session else { throw RuntimeHostError.readinessTimedOut }; let toolCount = try await McpProbe.toolsList(session, token: token); guard toolCount == 94 else { throw RuntimeHostError.verificationFailed("Expected 94 MCP tools, received \(toolCount).") }; let version = try await McpProbe.illustratorStatus(session, token: token); guard version == "29.8.3" else { throw RuntimeHostError.verificationFailed("Expected Illustrator 29.8.3, received \(version).") }; snapshot = RuntimeSnapshot(state: .ready, url: url, accessToken: token, toolCount: toolCount, illustratorVersion: version) } catch { let state: RuntimeState = (error as? RuntimeHostError).map { if case .readinessTimedOut = $0 { return .timedOut }; return .failed } ?? .failed; snapshot = RuntimeSnapshot(state: state, detail: error.localizedDescription); if runtime?.stop() != false { runtime = nil } } }
  @discardableResult public func stop() -> Bool {
    guard runtime?.stop() != false else {
      snapshot = RuntimeSnapshot(state: .failed, detail: "Child termination was not confirmed.")
      return false
    }
    runtime = nil; snapshot = RuntimeSnapshot(state: .stopped); return true
  }
  deinit { _ = runtime?.stop() }
}

// Dispatch sources deliver on a queue, never inside an asynchronous POSIX signal handler.
private final class SignalTerminationHandler: @unchecked Sendable {
  private var sources: [DispatchSourceSignal] = []
  private let lock = NSLock()
  private var requested = false
  init(controller: RuntimeHostController) {
    signal(SIGINT, SIG_IGN); signal(SIGTERM, SIG_IGN)
    let queue = DispatchQueue(label: "com.designproduction.runtime-host.signals")
    sources = [SIGINT, SIGTERM].map { number in
      let source = DispatchSource.makeSignalSource(signal: number, queue: queue)
      source.setEventHandler { [weak self] in
        guard let self, self.claimRequest() else { return }
        Task { @MainActor in
          if controller.stop() { print(RuntimeState.stopped.rawValue); exit(EXIT_SUCCESS) }
          FileHandle.standardError.write(Data("Child termination was not confirmed.\n".utf8))
          exit(EXIT_FAILURE)
        }
      }
      source.resume(); return source
    }
  }
  private func claimRequest() -> Bool { lock.withLock { guard !requested else { return false }; requested = true; return true } }
  func cancel() { sources.forEach { $0.cancel() }; signal(SIGINT, SIG_DFL); signal(SIGTERM, SIG_DFL) }
}

public enum RuntimeHostCommandLine {
  @MainActor public static func run(arguments: [String]) async {
    let controller = RuntimeHostController()
    let signals = SignalTerminationHandler(controller: controller)
    do {
      let configuration = try HostConfiguration.from(arguments: arguments)
      print(RuntimeState.starting.rawValue)
      await controller.start(configuration: configuration)
      let snapshot = controller.snapshot
      guard snapshot.state == .ready, let url = snapshot.url, let tools = snapshot.toolCount, let version = snapshot.illustratorVersion else { throw RuntimeHostError.verificationFailed(snapshot.detail ?? "Runtime verification failed.") }
      print(RuntimeState.ready.rawValue); print("MCP_URL=\(url.absoluteString)"); print("TOOLS=\(tools)"); print("ILLUSTRATOR_VERSION=\(version)")
    } catch {
      print(RuntimeState.failed.rawValue); FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
    }
    let stopped = controller.stop()
    signals.cancel()
    if stopped { print(RuntimeState.stopped.rawValue) }
    else { FileHandle.standardError.write(Data("Child termination was not confirmed.\n".utf8)); exit(EXIT_FAILURE) }
  }
}
