import Foundation
import Testing
import Darwin
@testable import DPMRuntimeHostCore

struct RuntimeProcessIdentityTests {
  private func nodeURL() throws -> URL {
    let paths = (ProcessInfo.processInfo.environment["PATH"] ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin")
      .split(separator: ":").map { URL(fileURLWithPath: String($0)).appendingPathComponent("node") }
    return try #require(paths.first(where: { FileManager.default.isExecutableFile(atPath: $0.path) }))
  }

  @Test(.timeLimit(.minutes(1))) func operatingSystemIdentityBindsChildPIDParentAndExecutablePath() throws {
    let node = try nodeURL()
    let child = Process()
    let output = Pipe()
    child.executableURL = node
    child.arguments = ["-e", "process.stdout.write('READY\\n'); setInterval(() => {}, 1000)"]
    child.standardOutput = output
    child.standardError = Pipe()
    try child.run()
    defer { if child.isRunning { child.terminate(); child.waitUntilExit() } }

    let ready = output.fileHandleForReading.availableData
    #expect(String(decoding: ready, as: UTF8.self).contains("READY"))
    let identity = try RuntimeProcessIdentityVerifier.inspectChild(nodePID: child.processIdentifier,
      expectedParentPID: getpid(), expectedNode: node)
    #expect(identity.pid == child.processIdentifier)
    #expect(identity.ppid == getpid())
    #expect(identity.executablePath == node.standardizedFileURL.path)
    #expect(identity.executableSHA256.count == 64)
  }

  @Test(.timeLimit(.minutes(1))) func mismatchedNodePathIsRejected() throws {
    let node = try nodeURL()
    let child = Process()
    let output = Pipe()
    child.executableURL = node
    child.arguments = ["-e", "process.stdout.write('READY\\n'); setInterval(() => {}, 1000)"]
    child.standardOutput = output
    child.standardError = Pipe()
    try child.run()
    defer { if child.isRunning { child.terminate(); child.waitUntilExit() } }
    _ = output.fileHandleForReading.availableData
    let wrong = URL(fileURLWithPath: "/usr/bin/false")
    #expect(throws: (any Error).self) {
      try RuntimeProcessIdentityVerifier.inspectChild(nodePID: child.processIdentifier,
        expectedParentPID: getpid(), expectedNode: wrong)
    }
  }

  @Test func missingBuildIdentityIsRejectedBeforeAnyProcessInspection() {
    #expect(throws: (any Error).self) {
      try RuntimeProcessIdentityVerifier.capture(nodePID: -1, runID: UUID(), buildID: "",
        expectedNode: URL(fileURLWithPath: "/node"), runtimeRoot: URL(fileURLWithPath: "/runtime"))
    }
  }
}
