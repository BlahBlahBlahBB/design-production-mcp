import Foundation
import Testing
@testable import DPMDesktop

struct CodexConnectionSetupTests {
  private let url = URL(string: "http://127.0.0.1:43136/mcp")!
  private let list = ["mcp", "list", "--json"]

  private func response(_ text: String, status: Int32 = 0) -> CodexConnectionSetup.CommandResult {
    .init(status: status, output: Data(text.utf8))
  }

  private func entry(endpoint: String, enabled: Bool = true, kind: String = "streamable_http",
                     credential: String = "DPM_DESKTOP_TOKEN") throws -> CodexConnectionSetup.CommandResult {
    let data = try JSONSerialization.data(withJSONObject: [[
      "name": "dpm-desktop", "enabled": enabled,
      "transport": ["type": kind, "url": endpoint, "bearer_token_env_var": credential],
    ]])
    return .init(status: 0, output: data)
  }

  @Test func addsOnlyNamedEntryAndVerifiesTheSavedConfiguration() throws {
    for readback in [try entry(endpoint: url.absoluteString), response("[]"), response("", status: 1)] {
      var calls: [[String]] = []
      var supplied = false
      var added = false
      let result = CodexConnectionSetup.apply(url: url, cli: { args in
        calls.append(args)
        #expect(args == list)
        return added ? readback : response(#"[{"name":"other-server"}]"#)
      }, readVersion: { "expected-version" }, writeEntry: { version in
        #expect(version == "expected-version")
        added = true
        return true
      }, installCredential: { supplied = true; return true })
      let matches = readback.status == 0 && readback.output != Data("[]".utf8)
      #expect(result == (matches ? .configured : .verificationFailed))
      #expect(supplied)
      #expect(calls == [list, list, list])
    }
  }

  @Test func reusesMatchingEntryAfterReadbackAndStopsOnConflict() throws {
    let valid = try entry(endpoint: url.absoluteString)
    let conflicts = [
      try entry(endpoint: "http://127.0.0.1:9000/mcp"),
      try entry(endpoint: url.absoluteString, enabled: false),
      try entry(endpoint: url.absoluteString, kind: "stdio"),
      try entry(endpoint: url.absoluteString, credential: "OTHER"),
    ]
    let scenarios: [(CodexConnectionSetup.Outcome, CodexConnectionSetup.CommandResult)] =
      [(.alreadyConfigured, valid)] + conflicts.map { (.conflict, $0) }
    for (expected, data) in scenarios {
      var reads = 0
      var supplied = false
      let result = CodexConnectionSetup.apply(url: url, cli: { args in
        #expect(args == list)
        reads += 1
        return data
      }, readVersion: { Issue.record("Must not prepare a write"); return nil },
         writeEntry: { _ in Issue.record("Must not write"); return false },
         installCredential: { supplied = true; return true })
      #expect(result == expected)
      #expect(supplied == (expected == .alreadyConfigured))
      #expect(reads == (supplied ? 2 : 1))
    }
  }

  @Test func unreadableConfigurationDoesNotWriteAnything() {
    let result = CodexConnectionSetup.apply(url: url, cli: { args in
      #expect(args == list)
      return response("", status: 1)
    }, readVersion: { nil }, writeEntry: { _ in false },
       installCredential: { Issue.record("Must not change credentials"); return false })
    #expect(result == .unreadable)
  }
}
