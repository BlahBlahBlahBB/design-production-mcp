import Foundation
import Darwin
import Testing
@testable import DPMRuntimeHostCore

private final class DrainBox: @unchecked Sendable {
  private let lock = NSLock()
  private var stored = Data()
  func set(_ value: Data) { lock.lock(); stored = value; lock.unlock() }
  var value: Data { lock.lock(); defer { lock.unlock() }; return stored }
}

private struct FixtureTrace {
  let exitCode: Int32
  let stdout: Data
  let stderr: Data
  let stdoutEOF: Bool
  let timedOut: Bool
  let terminated: Bool
}

struct FixtureLifecycleTests {
  @Test func strictLengthPrefixedCodecAcceptsOnlyOneCompleteObject() throws {
    let data = try FixtureFrameCodec.encode(["type": "hello", "sequence": 1])
    let decoded = try FixtureFrameCodec.decode(data)
    #expect(decoded["type"] as? String == "hello")
    #expect(throws: FixtureLifecycleError.self) { try FixtureFrameCodec.decode(data + data) }
    #expect(throws: FixtureLifecycleError.self) { try FixtureFrameCodec.decode(Data([0, 0, 0, 0])) }
    #expect(throws: FixtureLifecycleError.self) { try FixtureFrameCodec.decode(Data([0, 0, 16, 1])) }
  }

  @Test func onlyAckZeroExitAndEOFProveFixtureCleanShutdown() throws {
    let ack: [String: Any] = ["type": "shutdown_ack", "generation": "g-1", "instanceId": "i-1", "sequence": 1, "result": "FIXTURE_CLEAN_SHUTDOWN"]
    #expect(try FixtureShutdownProof.assess(ack: ack, exitCode: 0, stdoutEOF: true, generation: "g-1", instanceId: "i-1").result == "FIXTURE_CLEAN_SHUTDOWN")
    #expect(throws: FixtureLifecycleError.self) { try FixtureShutdownProof.assess(ack: ack, exitCode: nil, stdoutEOF: true, generation: "g-1", instanceId: "i-1") }
    #expect(throws: FixtureLifecycleError.self) { try FixtureShutdownProof.assess(ack: nil, exitCode: 0, stdoutEOF: true, generation: "g-1", instanceId: "i-1") }
    #expect(throws: FixtureLifecycleError.self) { try FixtureShutdownProof.assess(ack: ack, exitCode: 0, stdoutEOF: false, generation: "g-1", instanceId: "i-1") }
    #expect(throws: FixtureLifecycleError.self) { try FixtureShutdownProof.assess(ack: ack, exitCode: 1, stdoutEOF: true, generation: "g-1", instanceId: "i-1") }
    #expect(throws: FixtureLifecycleError.self) { try FixtureShutdownProof.assess(ack: ack, exitCode: 0, stdoutEOF: true, generation: "g-2", instanceId: "i-1") }
  }

  private func runFixture(generation: String = "test-generation-7", extraEnvironment: [String: String] = [:], timeout: TimeInterval = 3) throws -> FixtureTrace {
    guard let node = ProcessInfo.processInfo.environment["PATH"]?.split(separator: ":").map({ String($0) + "/node" }).first(where: FileManager.default.isExecutableFile(atPath:)) else {
      throw FixtureLifecycleError.unexpectedFrame
    }
    let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Fixtures/lifecycle-fixture.mjs")
    let instance = "fixture-instance-9"
    let process = Process(); process.executableURL = URL(fileURLWithPath: node); process.arguments = [fixture.path]
    let environment = ["DPM_FIXTURE_GENERATION": generation, "DPM_FIXTURE_INSTANCE_ID": instance].merging(extraEnvironment) { _, new in new }
    process.environment = ProcessInfo.processInfo.environment.merging(environment) { _, new in new }
    let stdin = Pipe(), stdout = Pipe(), stderr = Pipe()
    process.standardInput = stdin; process.standardOutput = stdout; process.standardError = stderr
    let termination = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in termination.signal() }
    try process.run()
    let output = DrainBox(), errors = DrainBox(), drains = DispatchGroup()
    drains.enter(); DispatchQueue.global().async { output.set(stdout.fileHandleForReading.readDataToEndOfFile()); drains.leave() }
    drains.enter(); DispatchQueue.global().async { errors.set(stderr.fileHandleForReading.readDataToEndOfFile()); drains.leave() }
    let input = try FixtureFrameCodec.encode(["type": "hello", "generation": generation, "instanceId": instance, "sequence": 1]) + FixtureFrameCodec.encode(["type": "shutdown", "generation": generation, "instanceId": instance, "sequence": 2])
    stdin.fileHandleForWriting.write(input); try stdin.fileHandleForWriting.close()
    var terminated = termination.wait(timeout: .now() + timeout) == .success
    let timedOut = !terminated
    if timedOut {
      process.terminate()
      terminated = termination.wait(timeout: .now() + 0.25) == .success
      if !terminated {
        _ = kill(process.processIdentifier, SIGKILL)
        termination.wait()
        terminated = true
      }
    }
    drains.wait()
    return FixtureTrace(exitCode: process.terminationStatus, stdout: output.value, stderr: errors.value, stdoutEOF: true, timedOut: timedOut, terminated: terminated)
  }

  @Test func fixtureCleanShutdownDrainsBothStreamsAndChecksExitAndEOF() throws {
    let trace = try runFixture(extraEnvironment: ["DPM_FIXTURE_STDERR_BYTES": "262144"])
    #expect(!trace.timedOut)
    #expect(trace.terminated)
    #expect(trace.exitCode == 0)
    #expect(trace.stderr.count == 262_144)
    #expect(trace.stdoutEOF)
    let ack = try FixtureFrameCodec.decode(trace.stdout)
    print("FIXTURE_RAW normal ack=\(ack) exitCode=\(trace.exitCode) stdoutEOF=\(trace.stdoutEOF) stderrBytes=\(trace.stderr.count) timedOut=\(trace.timedOut)")
    #expect(ack["sequence"] as? Int == 1) // response direction starts independently at 1
    let proof = try FixtureShutdownProof.assess(ack: ack, exitCode: trace.exitCode, stdoutEOF: trace.stdoutEOF, generation: "test-generation-7", instanceId: "fixture-instance-9")
    #expect(proof.result == "FIXTURE_CLEAN_SHUTDOWN")
  }

  @Test func ackWithoutExitTimesOutCleansOnlyFixtureAndCannotBeClean() throws {
    let trace = try runFixture(extraEnvironment: ["DPM_FIXTURE_HANG_AFTER_ACK": "1"], timeout: 0.2)
    #expect(trace.timedOut)
    #expect(trace.terminated)
    #expect(trace.stdoutEOF)
    #expect(trace.exitCode != 0)
    let ack = try FixtureFrameCodec.decode(trace.stdout)
    print("FIXTURE_RAW timeout ack=\(ack) cleanupExitCode=\(trace.exitCode) stdoutEOF=\(trace.stdoutEOF) timedOut=\(trace.timedOut)")
    #expect(throws: FixtureLifecycleError.self) {
      try FixtureShutdownProof.assess(ack: ack, exitCode: trace.exitCode, stdoutEOF: trace.stdoutEOF, generation: "test-generation-7", instanceId: "fixture-instance-9", timedOut: trace.timedOut)
    }
    #expect(throws: FixtureLifecycleError.self) {
      try FixtureShutdownProof.assess(ack: ack, exitCode: 0, stdoutEOF: true, generation: "test-generation-7", instanceId: "fixture-instance-9", timedOut: true)
    }
  }

  @Test func rejectsNonzeroExitAndIncompleteStdoutFrame() throws {
    let failure = try runFixture(extraEnvironment: ["DPM_FIXTURE_EXIT_NONZERO": "1"])
    #expect(!failure.timedOut)
    #expect(failure.terminated)
    #expect(failure.exitCode == 73)
    let ack = try FixtureFrameCodec.decode(failure.stdout)
    print("FIXTURE_RAW nonzero ack=\(ack) exitCode=\(failure.exitCode) stdoutEOF=\(failure.stdoutEOF)")
    #expect(throws: FixtureLifecycleError.self) {
      try FixtureShutdownProof.assess(ack: ack, exitCode: failure.exitCode, stdoutEOF: failure.stdoutEOF, generation: "test-generation-7", instanceId: "fixture-instance-9")
    }
    let truncated = try runFixture(extraEnvironment: ["DPM_FIXTURE_TRUNCATE_ACK": "1"])
    #expect(!truncated.timedOut)
    #expect(truncated.terminated)
    #expect(truncated.exitCode == 0)
    #expect(throws: FixtureLifecycleError.self) { try FixtureFrameCodec.decode(truncated.stdout) }
    print("FIXTURE_RAW truncated bytes=\(truncated.stdout as NSData) exitCode=\(truncated.exitCode) stdoutEOF=\(truncated.stdoutEOF)")
  }

  @Test func oldGenerationAndWrongSequenceCannotProveClean() throws {
    let oldAck: [String: Any] = ["type": "shutdown_ack", "generation": "generation-old", "instanceId": "fixture-instance-9", "sequence": 1, "result": "FIXTURE_CLEAN_SHUTDOWN"]
    #expect(throws: FixtureLifecycleError.self) {
      try FixtureShutdownProof.assess(ack: oldAck, exitCode: 0, stdoutEOF: true, generation: "generation-current", instanceId: "fixture-instance-9")
    }
    var wrongDirectionSequence = oldAck
    wrongDirectionSequence["generation"] = "generation-current"
    wrongDirectionSequence["sequence"] = 2
    #expect(throws: FixtureLifecycleError.self) {
      try FixtureShutdownProof.assess(ack: wrongDirectionSequence, exitCode: 0, stdoutEOF: true, generation: "generation-current", instanceId: "fixture-instance-9")
    }
  }

  @Test func aNewFixtureGenerationDoesNotClearBusinessUnknown() throws {
    var reducer = try RuntimeStatusReducer(expectedInstanceId: "business-instance")
    let unknown = try RuntimeStatusMessage(instanceId: "business-instance", sequence: 1, status: .unknown, simulated: true).encoded()
    try reducer.accept(unknown)
    let trace = try runFixture(generation: "new-fixture-generation")
    #expect(!trace.timedOut)
    #expect(trace.terminated)
    #expect(trace.exitCode == 0)
    #expect(reducer.snapshot.status == .unknown)
    #expect(reducer.snapshot.shutdownEvidence == .notProvided)
  }
}
