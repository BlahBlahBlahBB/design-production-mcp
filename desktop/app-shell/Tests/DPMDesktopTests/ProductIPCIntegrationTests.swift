#if DPM_PRODUCT_BUILD
import Foundation
import Testing
@testable import DPMDesktop

@MainActor
private final class ProductIPCFixture {
  let root: URL
  private let node: String
  private let runtime: String
  private let dependencies: String
  private let launcher: String
  private let reference: URL
  private let token = UUID().uuidString + UUID().uuidString
  let master: String
  let work: String
  let uuid = "01234567-0000-4000-9000-0123456789ab"
  let files = FileManager.default

  init() throws {
    let env = ProcessInfo.processInfo.environment
    node = try #require(env["DPM_QA_NODE_PATH"])
    runtime = try #require(env["DPM_R1_RUNTIME"])
    dependencies = URL(fileURLWithPath: runtime + "/node_modules").resolvingSymlinksInPath().path
    launcher = try #require(env["DPM_R1_LAUNCHER"])
    reference = URL(fileURLWithPath: try #require(env["DPM_R1_DESCRIPTOR_REFERENCE"]))
    root = URL(fileURLWithPath: try #require(env["DPM_R1_FIXTURE_PARENT"]), isDirectory: true)
      .appendingPathComponent("dpm-p2b-ipc-" + UUID().uuidString)
    master = root.appendingPathComponent("docs/MASTER.ai").path
    work = root.appendingPathComponent("docs/WORK.ai").path
    try files.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    for name in ["home", "tmp", "docs"] {
      try files.createDirectory(at: root.appendingPathComponent(name), withIntermediateDirectories: false)
    }
    try Data("inert MASTER fixture".utf8).write(to: URL(fileURLWithPath: master))
  }

  func cleanup() { try? files.removeItem(at: root) }
  func marker(_ name: String) throws { try Data().write(to: root.appendingPathComponent(name)) }
  func release(_ name: String) throws { try files.removeItem(at: root.appendingPathComponent(name)) }
  func events(_ type: String) -> Int {
    guard let lines = try? String(contentsOf: root.appendingPathComponent("events.ndjson"), encoding: .utf8) else { return 0 }
    return lines.split(separator: "\n").count { line in
      let event = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
      return event?["type"] as? String == type
    }
  }
  var calls: Int { events("handler") }
  func readTerminal() throws -> [String: Any] {
    let dir = root.appendingPathComponent("state/global-admission")
    let entries = try files.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
    let record = try #require(entries.first { $0.lastPathComponent.hasPrefix("record-") })
    return try #require(JSONSerialization.jsonObject(with: Data(contentsOf: record)) as? [String: Any])
  }
  var stateExists: Bool { files.fileExists(atPath: root.appendingPathComponent("state").path) }

  func assertDescriptors(_ response: [String: Any]) throws {
    let expected = try JSONSerialization.jsonObject(with: Data(contentsOf: reference)) as? NSArray
    let result = try #require(response["result"] as? [String: Any])
    let tools = try #require(result["tools"] as? NSArray)
    try #require(tools.count == 94)
    try #require(tools == expected)
    try #require(result["nextCursor"] == nil)
  }

  func child(generation: UInt64) throws -> ProductIPCChild {
    let port = Int.random(in: 45000...62000)
    let child = Process()
    let layout = URL(fileURLWithPath: launcher).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
    child.executableURL = URL(fileURLWithPath: node)
    child.arguments = ["--permission", "--allow-fs-write=" + root.path]
      + [root.path, layout, runtime, dependencies].map { "--allow-fs-read=" + $0 }
      + [runtime + "/tests/p1a-inert-runtime.mjs"]
    let instance = UUID().uuidString.lowercased()
    child.environment = [
      "HOME": root.appendingPathComponent("home").path,
      "TMPDIR": root.appendingPathComponent("tmp").path,
      "PATH": "/dpm-r1-no-executables",
      "P1A_MODE": "p2b-r1",
      "P1A_FIXTURE_ROOT": root.path,
      "P1A_HTTP_ENTRY": runtime + "/dist/src/mcp/http.js",
      "P1A_LAUNCHER": launcher,
      "P1A_FORBIDDEN_PRODUCT_STATE": NSHomeDirectory() + "/Library/Application Support/com.dpm.desktop.delivery02",
      "DPM_MCP_ACCESS_TOKEN": token,
      "DPM_MCP_HTTP_PORT": String(port),
      "DPM_PRODUCT_INSTANCE_ID": instance,
      "DPM_PRODUCT_GENERATION": String(generation),
    ]
    child.currentDirectoryURL = root
    return try ProductIPCChild(child, port: port, token: token, instance: instance, generation: generation)
  }

  func scope(workPath: String? = nil) -> [String: Any] {
    ["masterPath": master, "workPath": workPath ?? work, "firstRunApproved": true,
     "edit": ["uuid": uuid, "opacity": 65]]
  }
}

@MainActor
private final class ProductIPCChild {
  let child: Process
  let pipes: ProductChildPipes
  let output: ProductChildOutput
  let port: Int
  private let token: String
  private let instance: String
  private let generation: UInt64
  private var sequence: UInt64 = 0
  private var frames: [ProductControlFrame] = []

  init(_ child: Process, port: Int, token: String, instance: String, generation: UInt64) throws {
    self.child = child
    self.port = port
    self.token = token
    self.instance = instance
    self.generation = generation
    pipes = try ProductChildPipes(child)
    let output = ProductChildOutput(instanceId: instance, generation: generation)
    self.output = output
    pipes.output.fileHandleForReading.readabilityHandler = { output.append($0.availableData, stream: "stdout") }
    pipes.errors.fileHandleForReading.readabilityHandler = { output.append($0.availableData, stream: "stderr") }
    try child.run()
  }

  func cleanup() {
    try? pipes.input.fileHandleForWriting.close()
    if child.isRunning { kill(child.processIdentifier, SIGKILL) }
    child.waitUntilExit()
    pipes.output.fileHandleForReading.readabilityHandler = nil
    pipes.errors.fileHandleForReading.readabilityHandler = nil
  }

  func start() async throws {
    let hello = try await event("hello")
    try #require(hello.payload["pid"] as? Int == Int(child.processIdentifier))
    try send("start")
    _ = try await event("ready")
    try #require(output.ready(pid: child.processIdentifier, port: port))
  }

  @discardableResult
  func send(_ kind: String, payload: [String: Any] = [:], requestId: String? = nil) throws -> Data {
    sequence += 1
    let data = try ProductControlFrame(instanceId: instance, generation: generation, sequence: sequence,
      type: kind, requestId: requestId, payload: payload).encoded()
    try pipes.input.fileHandleForWriting.write(contentsOf: data)
    return data
  }

  func take(_ kind: String, id: String? = nil) -> ProductControlFrame? {
    frames += output.takeFrames()
    guard let index = frames.firstIndex(where: { $0.type == kind && (id == nil || $0.requestId == id) }) else { return nil }
    return frames.remove(at: index)
  }
  func event(_ kind: String, id: String? = nil) async throws -> ProductControlFrame {
    for _ in 0..<300 {
      if let frame = take(kind, id: id) { return frame }
      try #require(child.isRunning, "Node exited before control event: \(output.tail.replacingOccurrences(of: token, with: "[redacted]").suffix(1600))")
      try #require(!output.failed())
      try await Task.sleep(for: .milliseconds(15))
    }
    throw URLError(.timedOut)
  }
  func awaitExit() async throws {
    for _ in 0..<300 {
      if !child.isRunning && output.drained { return }
      try await Task.sleep(for: .milliseconds(15))
    }
    throw URLError(.timedOut)
  }

  func rpc(_ method: String, session: String? = nil, params: [String: Any] = [:]) async throws -> ([String: Any], HTTPURLResponse) {
    var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/mcp")!, timeoutInterval: 5)
    request.httpMethod = method == "DELETE" ? "DELETE" : "POST"
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    request.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("2025-06-18", forHTTPHeaderField: "MCP-Protocol-Version")
    if let session { request.setValue(session, forHTTPHeaderField: "Mcp-Session-Id") }
    if method != "DELETE" {
      var body: [String: Any] = ["jsonrpc": "2.0", "method": method, "params": params]
      if method != "notifications/initialized" { body["id"] = UUID().uuidString }
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let (bytes, response) = try await URLSession.shared.data(for: request)
    let http = try #require(response as? HTTPURLResponse)
    let body = String(decoding: bytes, as: UTF8.self)
    let line = body.split(separator: "\n").first { $0.hasPrefix("data: ") }
    let payload = line.map { Data($0.dropFirst(6).utf8) } ?? bytes
    return ((try? JSONSerialization.jsonObject(with: payload) as? [String: Any]) ?? [:], http)
  }

  func connect(_ name: String) async throws -> String {
    let (initial, response) = try await rpc("initialize", params: [
      "protocolVersion": "2025-06-18", "capabilities": [:], "clientInfo": ["name": name, "version": "1"]
    ])
    try #require(response.statusCode == 200 && initial["result"] != nil)
    let id = try #require(response.value(forHTTPHeaderField: "Mcp-Session-Id"))
    let opened = try await event("session_opened")
    try #require(opened.payload["sessionId"] as? String == id)
    let (_, notice) = try await rpc("notifications/initialized", session: id)
    try #require(notice.statusCode == 202)
    return id
  }
  func tool(_ name: String, session: String, args: [String: Any] = [:]) async throws -> [String: Any] {
    let (body, _) = try await rpc("tools/call", session: session, params: ["name": name, "arguments": args])
    return body
  }
  func grant(_ session: String, scope: [String: Any], id: String = UUID().uuidString.lowercased(), error: String? = nil) async throws -> String {
    let request = UUID().uuidString
    try send("grant", payload: ["sessionId": session, "grantId": id, "revision": 1, "scope": scope], requestId: request)
    let reply = try await event(error == nil ? "control_result" : "control_error", id: request)
    if let error { try #require(reply.payload["code"] as? String == error) }
    else { try #require(reply.payload["grantId"] as? String == id) }
    return id
  }
  func revoke(_ session: String, grant: String) throws -> String {
    let request = UUID().uuidString
    try send("revoke", payload: ["sessionId": session, "grantId": grant, "revision": 1], requestId: request)
    return request
  }
}

@MainActor
struct ProductIPCIntegrationTests {
  private func code(_ value: [String: Any]) -> String? {
    let result = value["result"] as? [String: Any]
    return (result?["structuredContent"] as? [String: Any])?["code"] as? String
  }
  private func denied(_ fixture: ProductIPCFixture, _ child: ProductIPCChild, _ session: String,
                      _ tool: String, _ expected: String, _ args: [String: Any] = [:]) async throws {
    let count = fixture.calls
    let result = try await child.tool(tool, session: session, args: args)
    try #require(code(result) == expected)
    try #require(fixture.calls == count)
  }
  private func waitFor(_ fixture: ProductIPCFixture, _ type: String) async throws {
    for _ in 0..<300 {
      if fixture.events(type) > 0 { return }
      try await Task.sleep(for: .milliseconds(15))
    }
    throw URLError(.timedOut)
  }

  @Test(.timeLimit(.minutes(1))) func discoveryAndScopedExecution() async throws {
    let f = try ProductIPCFixture()
    defer { f.cleanup() }
    let c = try f.child(generation: 101)
    defer { c.cleanup() }
    try await c.start()
    let a = try await c.connect("fixture A")
    let b = try await c.connect("fixture B")
    let (list, _) = try await c.rpc("tools/list", session: a)
    try f.assertDescriptors(list)
    try #require(!f.stateExists)
    try await denied(f, c, a, "get_document_info", "PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED")
    let (forged, _) = try await c.rpc("grant", session: a, params: ["sessionId": a, "scope": f.scope()])
    try #require(forged["error"] != nil)
    _ = try await c.tool("get_document_info", session: a, args: ["approved": true, "scope": f.scope()])
    try #require(f.calls == 0 && !f.stateExists)
    let grant = try await c.grant(a, scope: f.scope())
    try await denied(f, c, b, "get_document_info", "PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED")
    try await denied(f, c, a, "illustrator_status", "PRODUCT_SCOPE_DENIED")
    try await denied(f, c, a, "create_work_copy", "PRODUCT_SCOPE_DENIED",
                     ["masterPath": f.master, "workPath": f.master])
    let read = try await c.tool("get_document_info", session: a)
    try #require((read["result"] as? [String: Any])?["isError"] as? Bool != true && f.calls == 1)
    let copied = try await c.tool("create_work_copy", session: a, args: ["masterPath": f.master, "workPath": f.work])
    try #require((copied["result"] as? [String: Any])?["isError"] as? Bool != true && f.calls == 2)
    let master = try Data(contentsOf: URL(fileURLWithPath: f.master))
    try #require(master == Data("inert MASTER fixture".utf8))
    try #require(try Data(contentsOf: URL(fileURLWithPath: f.work)) == master)
    try f.files.moveItem(atPath: f.work, toPath: f.work + ".original")
    try Data("changed work identity".utf8).write(to: URL(fileURLWithPath: f.work))
    let edit: [String: Any] = ["uuid": f.uuid, "coordinate_system": "document", "properties": ["opacity": 65]]
    try await denied(f, c, a, "modify_object", "PRODUCT_SCOPE_DENIED", edit)
    let revoke = try c.revoke(a, grant: grant)
    _ = try await c.event("control_result", id: revoke)
    try await denied(f, c, a, "get_document_info", "PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED")
    _ = try await c.grant(b, scope: f.scope(workPath: f.work + ".next.ai"), id: grant, error: "PRODUCT_GRANT_ALREADY_USED")
    try await denied(f, c, b, "get_document_info", "PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED")
    try #require(f.calls == 2 && f.events("forbidden") == 0 && f.events("isolation") == 1)
    print("R1 discovery: descriptors=94 equal; approved mock dispatch=2; denied dispatch=0")
  }

  @Test(.timeLimit(.minutes(1))) func revocationBeforeAndAfterDispatch() async throws {
    for afterDispatch in [false, true] {
      let f = try ProductIPCFixture()
      defer { f.cleanup() }
      let c = try f.child(generation: afterDispatch ? 103 : 102)
      defer { c.cleanup() }
      try await c.start()
      let session = try await c.connect("fixture A")
      let other = try await c.connect("fixture B")
      let grant = try await c.grant(session, scope: f.scope())
      let hold = afterDispatch ? "hold-read" : "hold-gate"
      try f.marker(hold)
      let request = Task {
        let reply = try await c.tool("get_document_info", session: session)
        return (self.code(reply), (reply["result"] as? [String: Any])?["isError"] as? Bool)
      }
      try await waitFor(f, afterDispatch ? "handler" : "held_durable_gate")
      let sameWork: [String: Any] = ["masterPath": f.master, "workPath": f.work]
      try await denied(f, c, session, "create_work_copy", "MCP_BUSY", sameWork)
      let revoke = try c.revoke(session, grant: grant)
      // A later response proves the revoke frame has already reached the child,
      // while the revoked reservation still controls ACK ordering.
      _ = try await c.grant(other, scope: f.scope(), error: "PRODUCT_TASK_ALREADY_ACTIVE")
      try #require(c.take("control_result", id: revoke) == nil)
      try await denied(f, c, other, "create_work_copy", "PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED", sameWork)
      try f.release(hold)
      let result = try await request.value
      _ = try await c.event("control_result", id: revoke)
      if afterDispatch {
        try #require(result.1 != true)
      } else {
        try #require(result.0 == "UNKNOWN_EXECUTION_BLOCKED")
      }
      try #require(f.calls == (afterDispatch ? 1 : 0))
      try await denied(f, c, session, "get_document_info", "PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED")
      print("R1 revoke: previously dispatched=\(afterDispatch) mock dispatch=\(f.calls), ACK after durable decision")
    }
  }

  @Test(.timeLimit(.minutes(1))) func controlFailureAndShutdown() async throws {
    for fault in ["EOF", "bad JSON", "duplicate frame", "wrong generation"] {
      let f = try ProductIPCFixture()
      defer { f.cleanup() }
      let c = try f.child(generation: 104)
      defer { c.cleanup() }
      try await c.start()
      let session = try await c.connect("fixture")
      let grant = UUID().uuidString.lowercased()
      let payload: [String: Any] = ["sessionId": session, "grantId": grant, "revision": 1, "scope": f.scope()]
      let data = try c.send("grant", payload: payload, requestId: "approved")
      _ = try await c.event("control_result", id: "approved")
      switch fault {
      case "EOF": try c.pipes.input.fileHandleForWriting.close()
      case "bad JSON": try c.pipes.input.fileHandleForWriting.write(contentsOf: Data("{\n".utf8))
      case "duplicate frame": try c.pipes.input.fileHandleForWriting.write(contentsOf: data)
      default:
        try c.pipes.input.fileHandleForWriting.write(contentsOf:
          ProductControlFrame(instanceId: "unmatched fixture", generation: 11, sequence: 3, type: "grant", requestId: "wrong", payload: payload).encoded())
      }
      try await c.awaitExit()
      try #require(c.child.terminationStatus == (fault == "EOF" ? 0 : 1))
      do {
        _ = try await c.rpc("tools/list", session: session)
        Issue.record("listener still accepted a connection after child exit")
      } catch let error as URLError {
        try #require(error.code == .cannotConnectToHost || error.code == .networkConnectionLost)
      }
      try #require(f.calls == 0 && !f.stateExists)
      print("R1 control close: \(fault), mock dispatch=0, listener closed")
    }
  }

  @Test(.timeLimit(.minutes(1))) func pipeCloseWhileDispatchIsPending() async throws {
    let f = try ProductIPCFixture()
    defer { f.cleanup() }
    let c = try f.child(generation: 107)
    defer { c.cleanup() }
    try await c.start()
    let session = try await c.connect("fixture")
    _ = try await c.grant(session, scope: f.scope())
    try f.marker("hold-gate")
    let request = Task {
      self.code(try await c.tool("get_document_info", session: session))
    }
    try await waitFor(f, "held_durable_gate")
    try c.pipes.input.fileHandleForWriting.close()
    try await waitFor(f, "authority_closed")
    try f.release("hold-gate")
    // Shutdown may close the HTTP response before it can reach the client.
    // The durable record and actual callback count decide the assertion.
    _ = await request.result
    try await c.awaitExit()
    let journal = f.root.appendingPathComponent("state/global-admission")
    let records = try f.files.contentsOfDirectory(at: journal, includingPropertiesForKeys: nil)
    let record = try #require(records.first { $0.lastPathComponent.hasPrefix("record-") })
    let persisted = try JSONSerialization.jsonObject(with: Data(contentsOf: record)) as? [String: Any]
    try #require(persisted?["state"] as? String == "unknown_execution_result")
    try #require(c.child.terminationStatus == 0 && f.calls == 0)
    print("R1 pipe close during durable gate: mock dispatch=0, UNKNOWN retained")
  }

  private func recoveryFrame(_ child: ProductIPCChild, _ type: String, _ payload: [String: Any] = [:],
                             response: String = "recovery_result") async throws -> ProductControlFrame {
    let id = UUID().uuidString
    try child.send(type, payload: payload, requestId: id)
    return try await child.event(response, id: id)
  }

  private func recoveryCandidate(_ child: ProductIPCChild) async throws -> [String: String] {
    let frame = try await recoveryFrame(child, "recovery_inspect")
    return try #require(frame.payload["candidate"] as? [String: String])
  }

  private func recoveryReference(_ candidate: [String: String]) -> [String: String] {
    candidate.filter { $0.key == "executionId" || $0.key == "head" }
  }

  @Test(.timeLimit(.minutes(1))) func recoverProvenReadWithoutRedispatch() async throws {
    let f = try ProductIPCFixture()
    defer { f.cleanup() }
    let c = try f.child(generation: 301)
    defer { c.cleanup() }
    try await c.start()
    let a = try await c.connect("recovery origin")
    let b = try await c.connect("other")
    let grant = try await c.grant(a, scope: f.scope())
    try f.marker("fail-read-terminal")
    let read = try await c.tool("get_document_info", session: a, args: ["coordinate_system": "document"])
    try #require(code(read) == "UNKNOWN_EXECUTION_BLOCKED" && f.calls == 1)
    let candidate = try await recoveryCandidate(c)
    try #require(candidate["result"] == "confirmed_success")
    let reference = recoveryReference(candidate)
    let (forged, _) = try await c.rpc("recovery_apply", session: b, params: reference)
    try #require(forged["error"] != nil && f.calls == 1)
    for (key, value) in [("executionId", UUID().uuidString.lowercased()), ("head", String(repeating: "0", count: 64))] {
      var wrong = reference
      wrong[key] = value
      let denied = try await recoveryFrame(c, "recovery_apply", wrong, response: "control_error")
      try #require(denied.payload["code"] as? String == "PRODUCT_RECOVERY_REFERENCE_MISMATCH" && f.calls == 1)
    }

    try f.marker("hold-recovery-terminal")
    let recovery = UUID().uuidString
    try c.send("recovery_apply", payload: reference, requestId: recovery)
    try await waitFor(f, "held_recovery_terminal")
    try await denied(f, c, a, "create_work_copy", "UNKNOWN_EXECUTION_BLOCKED",
                     ["masterPath": f.master, "workPath": f.work])
    let revoke = try c.revoke(a, grant: grant)
    _ = try await c.event("control_result", id: revoke)
    _ = try await c.grant(b, scope: f.scope())
    try await denied(f, c, b, "get_document_info", "UNKNOWN_EXECUTION_BLOCKED")
    try f.release("hold-recovery-terminal")
    let recovered = try await c.event("recovery_result", id: recovery)
    try #require(recovered.payload["candidate"] as? [String: String] == candidate && f.calls == 1)
    let disk = try f.readTerminal()
    try #require(disk["state"] as? String == "confirmed_success" &&
                 disk["productHistoryHead"] as? String == candidate["head"])
    let replay = try await recoveryFrame(c, "recovery_apply", reference, response: "control_error")
    try #require(replay.payload["code"] as? String == "PRODUCT_RECOVERY_REFERENCE_MISMATCH")
    try await denied(f, c, a, "get_document_info", "PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED")
    try await denied(f, c, b, "illustrator_status", "PRODUCT_SCOPE_DENIED")
    try await denied(f, c, b, "create_work_copy", "PRODUCT_SCOPE_DENIED", ["masterPath": f.master, "workPath": f.master])
    try #require(f.calls == 1)
    try #require(try Data(contentsOf: URL(fileURLWithPath: f.master)) == Data("inert MASTER fixture".utf8))
    print("R3 confirmed success: original calls=1, recovery/replay/concurrent calls=0")
  }

  @Test(.timeLimit(.minutes(1))) func recoverProvenNoDispatchAfterPipeClosureAndRestart() async throws {
    let f = try ProductIPCFixture()
    defer { f.cleanup() }
    let old = try f.child(generation: 302)
    defer { old.cleanup() }
    try await old.start()
    let a = try await old.connect("cancel origin")
    _ = try await old.grant(a, scope: f.scope())
    try f.marker("hold-gate")
    let request = Task {
      self.code(try await old.tool("get_document_info", session: a, args: ["coordinate_system": "document"]))
    }
    try await waitFor(f, "held_durable_gate")
    try old.pipes.input.fileHandleForWriting.close()
    try await waitFor(f, "authority_closed")
    try f.release("hold-gate")
    _ = await request.result
    try await old.awaitExit()
    try #require(f.calls == 0 && old.child.terminationStatus == 0)

    let c = try f.child(generation: 303)
    defer { c.cleanup() }
    try await c.start()
    let candidate = try await recoveryCandidate(c)
    try #require(candidate["result"] == "confirmed_not_written")
    let recovered = try await recoveryFrame(c, "recovery_apply", recoveryReference(candidate))
    try #require(recovered.payload["candidate"] as? [String: String] == candidate && f.calls == 0)
    let disk = try f.readTerminal()
    try #require(disk["state"] as? String == "confirmed_not_written" && disk["nativeReceipts"] == nil)
    let b = try await c.connect("new authorized work")
    try await denied(f, c, b, "create_work_copy", "PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED",
                     ["masterPath": f.master, "workPath": f.work])
    _ = try await c.grant(b, scope: f.scope())
    let copy = try await c.tool("create_work_copy", session: b, args: ["masterPath": f.master, "workPath": f.work])
    try #require((copy["result"] as? [String: Any])?["isError"] as? Bool != true && f.calls == 1)
    try #require(try Data(contentsOf: URL(fileURLWithPath: f.work)) == Data("inert MASTER fixture".utf8))
    print("R3 confirmed no dispatch: original/recovery calls=0; separately authorized copy calls=1")
  }

  @Test(.timeLimit(.minutes(1))) func mismatchedReadEvidenceCannotCloseUnknown() async throws {
    for fault in ["wrong-read-binding", "wrong-read-receipt"] {
      let f = try ProductIPCFixture()
      defer { f.cleanup() }
      let c = try f.child(generation: 306)
      defer { c.cleanup() }
      try await c.start()
      let a = try await c.connect("inconsistent proof")
      _ = try await c.grant(a, scope: f.scope())
      try f.marker(fault)
      let read = try await c.tool("get_document_info", session: a, args: ["coordinate_system": "document"])
      try #require(code(read) == "UNKNOWN_EXECUTION_BLOCKED" && f.calls == 1)
      let disk = try f.readTerminal()
      try #require(disk["state"] as? String == "unknown_execution_result")
      let inspect = try await recoveryFrame(c, "recovery_inspect")
      try #require(inspect.payload["candidate"] is NSNull)
      try await denied(f, c, a, "create_work_copy", "UNKNOWN_EXECUTION_BLOCKED",
                       ["masterPath": f.master, "workPath": f.work])
      try #require(f.calls == 1)
    }
    print("R3 mismatched local evidence: wrong scope or request-bound receipt, additional calls=0")
  }

  @Test(.timeLimit(.minutes(1))) func interruptedRecoveryRemainsBlockedAfterRestart() async throws {
    let f = try ProductIPCFixture()
    defer { f.cleanup() }
    let old = try f.child(generation: 304)
    defer { old.cleanup() }
    try await old.start()
    let a = try await old.connect("crash origin")
    _ = try await old.grant(a, scope: f.scope())
    try f.marker("fail-read-terminal")
    let read = try await old.tool("get_document_info", session: a, args: ["coordinate_system": "document"])
    try #require(code(read) == "UNKNOWN_EXECUTION_BLOCKED" && f.calls == 1)
    let candidate = try await recoveryCandidate(old)
    try f.marker("hold-recovery-terminal")
    try old.send("recovery_apply", payload: recoveryReference(candidate), requestId: UUID().uuidString)
    try await waitFor(f, "held_recovery_terminal")
    try #require(kill(old.child.processIdentifier, SIGKILL) == 0)
    try await old.awaitExit()
    try f.release("hold-recovery-terminal")

    let c = try f.child(generation: 305)
    defer { c.cleanup() }
    try await c.start()
    let inspect = try await recoveryFrame(c, "recovery_inspect")
    try #require(inspect.payload["candidate"] is NSNull)
    let deniedReplay = try await recoveryFrame(c, "recovery_apply", recoveryReference(candidate), response: "control_error")
    try #require(deniedReplay.payload["code"] as? String == "PRODUCT_RECOVERY_REFERENCE_MISMATCH")
    let b = try await c.connect("after crash")
    _ = try await c.grant(b, scope: f.scope())
    try await denied(f, c, b, "get_document_info", "UNKNOWN_EXECUTION_BLOCKED")
    try #require(f.calls == 1)
    print("R3 interrupted recovery: persistent lock, original calls=1, additional calls=0")
  }

  @Test(.timeLimit(.minutes(1))) func timeoutRemainsUnknownAcrossRevokeAndRestart() async throws {
    let f = try ProductIPCFixture()
    defer { f.cleanup() }
    let old = try f.child(generation: 105)
    defer { old.cleanup() }
    try await old.start()
    let a = try await old.connect("fixture A")
    let grant = try await old.grant(a, scope: f.scope())
    try f.marker("timeout-read")
    let result = try await old.tool("get_document_info", session: a)
    try #require(code(result) == "UNKNOWN_EXECUTION_BLOCKED" && f.calls == 1)
    try await denied(f, old, a, "create_work_copy", "UNKNOWN_EXECUTION_BLOCKED",
                     ["masterPath": f.master, "workPath": f.work])
    let revoke = try old.revoke(a, grant: grant)
    _ = try await old.event("control_result", id: revoke)
    _ = try await old.rpc("DELETE", session: a)
    _ = try await old.event("session_closed")
    let b = try await old.connect("fixture B")
    _ = try await old.grant(b, scope: f.scope())
    try await denied(f, old, b, "get_document_info", "UNKNOWN_EXECUTION_BLOCKED")
    try #require(kill(old.child.processIdentifier, SIGKILL) == 0)
    try await old.awaitExit()
    try #require(old.child.terminationStatus == SIGKILL)
    let restarted = try f.child(generation: 106)
    defer { restarted.cleanup() }
    try await restarted.start()
    _ = try await restarted.grant(b, scope: f.scope(), error: "PRODUCT_SESSION_NOT_ACTIVE")
    let fresh = try await restarted.connect("fixture fresh")
    try await denied(f, restarted, fresh, "get_document_info", "PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED")
    _ = try await restarted.grant(fresh, scope: f.scope())
    try await denied(f, restarted, fresh, "get_document_info", "UNKNOWN_EXECUTION_BLOCKED")
    try await denied(f, restarted, fresh, "reconcile_work_copy", "PRODUCT_SCOPE_DENIED",
                     ["attemptId": UUID().uuidString])
    let inspect = try await recoveryFrame(restarted, "recovery_inspect")
    try #require(inspect.payload["candidate"] is NSNull)
    try #require(f.calls == 1 && f.events("forbidden") == 0 && f.events("isolation") == 2)
    print("R1 UNKNOWN: one timeout dispatch, zero redispatch after revoke, new session, abnormal exit and restart")
  }
}
#endif
