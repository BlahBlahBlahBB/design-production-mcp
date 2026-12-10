import AppKit
import Foundation

enum CodexConnectionSetup {
  static let server = "dpm-desktop"
  static let credential = "DPM_DESKTOP_TOKEN"

  enum Outcome: Equatable {
    case configured, alreadyConfigured, conflict, unreadable, unsupported, credentialFailed, addFailed, verificationFailed
  }

  private enum EntryState {
    case missing, matching, conflict, unreadable
  }

  struct CommandResult {
    let status: Int32
    let output: Data
  }

  static func detect() -> URL? {
    let home = FileManager.default.homeDirectoryForCurrentUser
    let workspace = NSWorkspace.shared
    let bundlePaths = [workspace.urlForApplication(withBundleIdentifier: "com.openai.codex"),
                       workspace.urlForApplication(withBundleIdentifier: "com.openai.chat")]
      .compactMap { $0 }
      .map { $0.appendingPathComponent("Contents/Resources/codex-cli/bin/codex") }
    let candidates = [
      home.appendingPathComponent(".local/bin/codex"),
      URL(fileURLWithPath: "/opt/homebrew/bin/codex"),
      URL(fileURLWithPath: "/usr/local/bin/codex"),
    ] + bundlePaths + [URL(fileURLWithPath: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex")]
    return candidates.first { FileManager.default.isExecutableFile(atPath: $0.path) }
  }

  nonisolated static func configure(cli: URL, url: URL, token: String) -> Outcome {
    apply(url: url, cli: { execute(cli, $0) }, readVersion: {
      let result = configRequest(cli, method: "config/read", params: ["includeLayers": true])
      let layers = result?["layers"] as? [[String: Any]] ?? []
      return layers.first { ($0["name"] as? [String: Any])?["type"] as? String == "user" }?["version"] as? String
    }, writeEntry: { version in
      let result = configRequest(cli, method: "config/value/write", params: [
        "keyPath": "mcp_servers.\(server)",
        "mergeStrategy": "replace",
        "expectedVersion": version,
        "value": ["url": url.absoluteString, "bearer_token_env_var": credential],
      ])
      return result?["status"] as? String == "ok"
    }, installCredential: {
      execute(URL(fileURLWithPath: "/bin/launchctl"), ["setenv", credential, token])?.status == 0
    })
  }

  nonisolated static func apply(url: URL, cli: ([String]) -> CommandResult?,
                                readVersion: () -> String?, writeEntry: (String) -> Bool,
                                installCredential: () -> Bool) -> Outcome {
    switch readEntry(url: url, cli: cli) {
    case .matching:
      return reuse(url: url, cli: cli, installCredential: installCredential)
    case .conflict:
      return .conflict
    case .unreadable:
      return .unreadable
    case .missing:
      break
    }

    guard let version = readVersion() else { return .unsupported }
    guard installCredential() else { return .credentialFailed }

    switch readEntry(url: url, cli: cli) {
    case .matching: return .alreadyConfigured
    case .conflict: return .conflict
    case .unreadable: return .unreadable
    case .missing: break
    }

    guard writeEntry(version) else {
      return readEntry(url: url, cli: cli) == .conflict ? .conflict : .addFailed
    }
    return readEntry(url: url, cli: cli) == .matching ? .configured : .verificationFailed
  }

  nonisolated private static func reuse(url: URL, cli: ([String]) -> CommandResult?,
                                       installCredential: () -> Bool) -> Outcome {
    guard installCredential() else { return .credentialFailed }
    return readEntry(url: url, cli: cli) == .matching ? .alreadyConfigured : .verificationFailed
  }

  nonisolated private static func readEntry(url: URL, cli: ([String]) -> CommandResult?) -> EntryState {
    guard let result = cli(["mcp", "list", "--json"]), result.status == 0,
          let entries = (try? JSONSerialization.jsonObject(with: result.output)) as? [[String: Any]],
          entries.allSatisfy({ $0["name"] is String }) else { return .unreadable }

    let matches = entries.filter { $0["name"] as? String == server }
    guard let entry = matches.first else { return .missing }
    guard matches.count == 1, entry["enabled"] as? Bool == true,
          let transport = entry["transport"] as? [String: Any],
          transport["type"] as? String == "streamable_http",
          transport["url"] as? String == url.absoluteString,
          transport["bearer_token_env_var"] as? String == credential,
          (transport["http_headers"] as? [String: Any])?.keys.contains(where: { $0.lowercased() == "authorization" }) != true,
          (transport["env_http_headers"] as? [String: Any])?.keys.contains(where: { $0.lowercased() == "authorization" }) != true
    else { return .conflict }
    return .matching
  }

  nonisolated private static func configRequest(_ binary: URL, method: String,
                                                params: [String: Any]) -> [String: Any]? {
    let process = Process()
    let input = Pipe()
    let output = Pipe()
    process.executableURL = binary
    process.arguments = ["app-server", "--stdio"]
    process.standardInput = input
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    do { try process.run() } catch { return nil }
    let timer = DispatchWorkItem { if process.isRunning { process.terminate() } }
    DispatchQueue.global().asyncAfter(deadline: .now() + 10, execute: timer)
    let writer = input.fileHandleForWriting
    let reader = output.fileHandleForReading
    defer {
      try? writer.close()
      try? reader.close()
      if process.isRunning { process.terminate() }
      process.waitUntilExit()
      timer.cancel()
    }

    func send(_ message: [String: Any]) throws {
      var data = try JSONSerialization.data(withJSONObject: message)
      data.append(10)
      try writer.write(contentsOf: data)
    }

    var buffer = Data()
    func response(id: Int) throws -> [String: Any]? {
      while true {
        if let newline = buffer.firstIndex(of: 10) {
          let line = Data(buffer[..<newline])
          buffer.removeSubrange(...newline)
          guard let message = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any],
                message["id"] as? Int == id else { continue }
          return message["result"] as? [String: Any]
        }
        let bytes = reader.availableData
        guard !bytes.isEmpty else { return nil }
        buffer.append(bytes)
      }
    }

    do {
      try send(["id": 1, "method": "initialize",
                "params": ["clientInfo": ["name": "dpm-desktop", "version": "1"]]])
      guard try response(id: 1) != nil else { return nil }
      try send(["method": "initialized"])
      try send(["id": 2, "method": method, "params": params])
      return try response(id: 2)
    } catch {
      return nil
    }
  }

  nonisolated private static func execute(_ binary: URL, _ arguments: [String]) -> CommandResult? {
    let process = Process()
    process.executableURL = binary
    process.arguments = arguments
    process.standardInput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    let pipe = Pipe()
    process.standardOutput = pipe
    do { try process.run() } catch { return nil }
    let timer = DispatchWorkItem { if process.isRunning { process.terminate() } }
    DispatchQueue.global().asyncAfter(deadline: .now() + 10, execute: timer)
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    timer.cancel()
    return CommandResult(status: process.terminationStatus, output: data)
  }
}
