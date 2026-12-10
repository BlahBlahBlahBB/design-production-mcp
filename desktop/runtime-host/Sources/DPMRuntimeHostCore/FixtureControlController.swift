import Foundation
import Darwin

public struct FixtureControlTrace: Sendable, Equatable {
  public let generation: UInt64
  public let instanceId: String
  public let readyObserved: Bool
  public let shutdownCompleteObserved: Bool
  public let processTerminated: Bool
  public let exitCode: Int32?
  public let stdoutEOF: Bool
  public let stderrEOF: Bool
  public let stderrBytes: Int
  public let timedOut: Bool
  public var controlReady: Bool { readyObserved && !timedOut && !processTerminated && exitCode == nil }
  public var cleanFixtureShutdown: Bool { shutdownCompleteObserved && processTerminated && exitCode == 0 && stdoutEOF && !timedOut }
  public var mcpConnected: Bool { false }
  public var businessReady: Bool { false }
  public var ownerVerified: Bool { false }
  public var businessUnknownCleared: Bool { false }
}

/// Mutable protocol observations are confined to the controller's serial event queue.
private final class FixtureControlRunState: @unchecked Sendable {
  var session: FixtureControlSession
  var decoder = FixtureControlStreamDecoder()
  var ready = false, complete = false, stdoutEOF = false, stderrEOF = false
  var stderrCount = 0
  init(instanceId: String, generation: UInt64) { session = FixtureControlSession(instanceId: instanceId, generation: generation) }
}

/// Reusable fixture-only process controller. The fixture path is supplied by the
/// package/test harness; no MCP executable or production runtime is accepted.
public final class FixtureControlController: @unchecked Sendable {
  private let nodeExecutable: URL
  private let fixture: URL?
  private let lock = NSLock()
  private var generation: UInt64 = 0
  private var active: Process?

  public init(nodeExecutable: URL) {
    self.nodeExecutable = nodeExecutable
    #if DPM_PRODUCT_BUILD
    self.fixture = try? FixtureQAResources.bundledFixtureURL()
    #else
    self.fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Fixtures/control-protocol-fixture.mjs")
    #endif
  }

  public func run(timeout: TimeInterval = 3, stderrBytes: Int = 0, stallBeforeReady: Bool = false) throws -> FixtureControlTrace {
    guard let fixture else { throw FixtureQAResources.ValidationError.unavailable }
    lock.lock(); generation += 1; let current = generation; lock.unlock()
    let instance = UUID().uuidString
    let process = Process(), input = Pipe(), output = Pipe(), errors = Pipe()
    process.executableURL = nodeExecutable; process.arguments = [fixture.path]
    var env = ProcessInfo.processInfo.environment
    env["DPM_FIXTURE_INSTANCE_ID"] = instance; env["DPM_FIXTURE_GENERATION"] = String(current)
    env["DPM_FIXTURE_STDERR_BYTES"] = String(max(0, min(stderrBytes, 262_144)))
    env["DPM_FIXTURE_STALL_BEFORE_READY"] = stallBeforeReady ? "1" : "0"
    process.environment = env; process.standardInput = input; process.standardOutput = output; process.standardError = errors
    lock.lock(); active = process; lock.unlock()

    let done = DispatchSemaphore(value: 0), term = DispatchSemaphore(value: 0)
    let events = DispatchQueue(label: "fixture.control.events.\(current)")
    let observed = FixtureControlRunState(instanceId: instance, generation: current)
    var terminated = false, exitCode: Int32?
    process.terminationHandler = { _ in term.signal() }
    output.fileHandleForReading.readabilityHandler = { handle in
      let chunk = handle.availableData
      events.async {
        if chunk.isEmpty { observed.stdoutEOF = true; output.fileHandleForReading.readabilityHandler = nil; done.signal(); return }
        do {
          for frame in try observed.decoder.append(chunk) {
            try observed.session.acceptChild(frame)
            if observed.session.state == .ready {
              observed.ready = true
              let id = UUID().uuidString
              let shutdown = try observed.session.makeShutdown(requestId: id)
              input.fileHandleForWriting.write(try shutdown.encoded()); input.fileHandleForWriting.closeFile()
            } else if observed.session.state == .terminal { observed.complete = true }
          }
        } catch { observed.complete = false; process.terminate(); done.signal() }
      }
    }
    errors.fileHandleForReading.readabilityHandler = { handle in
      let chunk = handle.availableData
      events.async { if chunk.isEmpty { observed.stderrEOF = true; errors.fileHandleForReading.readabilityHandler = nil } else { observed.stderrCount += chunk.count } }
    }
    try process.run()
    let deadline = Date().addingTimeInterval(max(0.05, timeout))
    var didTimeout = false
    while Date() < deadline {
      if term.wait(timeout: .now() + 0.01) == .success { terminated = true; exitCode = process.terminationStatus; break }
      if observed.stdoutEOF { break }
    }
    if !terminated && process.isRunning {
      didTimeout = true; process.terminate()
      if term.wait(timeout: .now() + .milliseconds(250)) != .success { _ = kill(process.processIdentifier, SIGKILL); term.wait() }
      terminated = true; exitCode = process.terminationStatus
    }
    output.fileHandleForReading.readabilityHandler = nil; errors.fileHandleForReading.readabilityHandler = nil
    if !observed.stdoutEOF { observed.stdoutEOF = output.fileHandleForReading.readDataToEndOfFile().isEmpty }
    if !observed.stderrEOF { observed.stderrEOF = errors.fileHandleForReading.readDataToEndOfFile().isEmpty }
    events.sync {}
    lock.lock(); if generation == current { active = nil }; lock.unlock()
    return FixtureControlTrace(generation: current, instanceId: instance, readyObserved: observed.ready,
      shutdownCompleteObserved: observed.complete, processTerminated: terminated, exitCode: exitCode,
      stdoutEOF: observed.stdoutEOF, stderrEOF: observed.stderrEOF, stderrBytes: observed.stderrCount, timedOut: didTimeout)
  }

  public func terminate() { lock.lock(); let process = active; lock.unlock(); if let process, process.isRunning { process.terminate() } }
}
