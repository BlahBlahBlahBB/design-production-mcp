import Foundation
import Darwin

/// Fixture-only prototype. Callers must provide trusted, protected resources.
/// All state is owned by `queue`; pipe reads run on separate queues.
public final class FixtureProcessSession: @unchecked Sendable {
  public enum Status: String, Sendable { case notStarted, starting, ready, shuttingDown, stoppedVerified, unverified }
  enum TerminalOutcome: Sendable, Equatable {
    case verified(generation: UInt64, instanceId: String, exitCode: Int32)
    case exitedUnverified(generation: UInt64, instanceId: String, exitCode: Int32?)
    case terminationUnconfirmed(generation: UInt64, instanceId: String, pid: Int32?)
    case launchFailed(generation: UInt64, instanceId: String)
    case drainUnconfirmed(generation: UInt64, instanceId: String, exitCode: Int32?, stdoutEOF: Bool, stderrEOF: Bool)
  }
  private var terminalOutcome: TerminalOutcome?
  private var terminalObservers: [@Sendable (TerminalOutcome) -> Void] = []
  struct Observation: Sendable {
    let pid: Int32?, generation: UInt64?, instanceId: String?
    let status: Status
    let hello: Bool, ready: Bool, running: Bool
    let stderrTail: String
    let sent: String?, received: String?
    let exited: Bool, exitCode: Int32?, terminationReason: String?, stdoutEOF: Bool, stderrEOF: Bool
    let stdoutReaderActive: Bool, stderrReaderActive: Bool, terminalOutcome: TerminalOutcome?
    let protocolError: Bool, timedOut: Bool
    let portConflictDetected: Bool
    let processCreationCount: Int
  }
  private var pid: Int32?, helloSeen = false, readySeen = false
  private var processCreationCount = 0
  private var sent: String?, received: String?
  private var protocolError = false, timedOut = false
  private var portConflictDetected = false
  private var stderrTail = ""
  func observe(_ completion: @escaping @Sendable (Observation) -> Void) {
    queue.async {
      completion(Observation(pid: self.pid, generation: self.protocolState?.generation,
        instanceId: self.protocolState?.instanceId, status: self.status,
        hello: self.helloSeen, ready: self.readySeen, running: self.process?.isRunning ?? false, stderrTail: self.stderrTail,
        sent: self.sent, received: self.received, exited: self.exited, exitCode: self.exitCode, terminationReason: self.terminationReason,
        stdoutEOF: self.stdoutEOF, stderrEOF: self.stderrEOF,
        stdoutReaderActive: self.stdoutReaderActive, stderrReaderActive: self.stderrReaderActive, terminalOutcome: self.terminalOutcome,
        protocolError: self.protocolError, timedOut: self.timedOut,
        portConflictDetected: self.portConflictDetected, processCreationCount: self.processCreationCount))
    }
  }
  func abortForTesting() { queue.async { self.failAndTerminate() } }
  func observeTerminal(_ observer: @escaping @Sendable (TerminalOutcome) -> Void) {
    queue.async {
      if let result = self.terminalOutcome { DispatchQueue.global().async { observer(result) } }
      else { self.terminalObservers.append(observer) }
    }
  }
  private let queue = DispatchQueue(label: "dpm.fixture.session")
  private let node: URL, fixture: URL
  private let timeout: TimeInterval
  private let testEnvironment: [String: String]
  private var process: Process?
  private var input: Pipe?, output: Pipe?, errors: Pipe?
  private var protocolState: FixtureControlSession?
  private var decoder = FixtureControlStreamDecoder()
  private var statusObserver: (@Sendable (UInt64, Status) -> Void)?
  private var statusRevision: UInt64 = 0
  func observeStatus(_ observer: @escaping @Sendable (UInt64, Status) -> Void) {
    queue.async { self.statusObserver = observer }
  }
  private var status: Status = .notStarted {
    didSet {
      statusRevision += 1
      let revision = statusRevision, value = status, observer = statusObserver
      DispatchQueue.global().async { observer?(revision, value) }
    }
  }
  private var stopRequested = false, complete = false, stdoutEOF = false, stderrEOF = false
  private var stdoutReaderActive = false, stderrReaderActive = false, drainDeadlineStarted = false
  private var exited = false, exitCode: Int32?, terminationReason: String?, failed = false

  public init(node: URL, fixture: URL, timeout: TimeInterval = 3, testEnvironment: [String: String] = [:]) {
    self.node = node; self.fixture = fixture; self.timeout = max(0.1, timeout); self.testEnvironment = testEnvironment
  }

  public func currentStatus(_ completion: @escaping @Sendable (Status) -> Void) {
    queue.async { completion(self.status) }
  }

  /// Completion acknowledges the request, not protocol readiness.
  public func start(_ completion: @escaping @Sendable (Status) -> Void) {
    queue.async {
      guard self.process == nil, self.status == .notStarted else { completion(self.status); return }
      let p = Process(), i = Pipe(), o = Pipe(), e = Pipe()
      let id = UUID().uuidString
      self.protocolState = FixtureControlSession(instanceId: id, generation: 1)
      p.executableURL = self.node; p.arguments = [self.fixture.path]
      var env = ProcessInfo.processInfo.environment
      env["DPM_FIXTURE_INSTANCE_ID"] = id; env["DPM_FIXTURE_GENERATION"] = "1"
      for (key, value) in self.testEnvironment { env[key] = value }
      p.environment = env; p.standardInput = i; p.standardOutput = o; p.standardError = e
      self.process = p; self.input = i; self.output = o; self.errors = e; self.status = .starting
      self.processCreationCount += 1
      p.terminationHandler = { [self] child in
        self.queue.async {
          self.exited = true; self.exitCode = child.terminationStatus
          self.terminationReason = child.terminationReason == .uncaughtSignal ? "signal" : "exit"
          self.startDrainDeadlineIfNeeded()
          if self.status == .ready || self.status == .starting { self.status = .unverified; self.failed = true }
          self.finishIfPossible()
        }
      }
      do { try p.run() } catch {
        self.failed = true
        self.status = .unverified
        self.process = nil
        for pipe in [i, o, e] {
          try? pipe.fileHandleForReading.close()
          try? pipe.fileHandleForWriting.close()
        }
        self.input = nil; self.output = nil; self.errors = nil
        // No child started: do not wait for termination or pipe EOF that cannot arrive.
        // This is distinct from an unconfirmed termination of an existing process.
        self.publishTerminal(.launchFailed(generation: 1, instanceId: id))
        completion(self.status)
        return
      }
      self.pid = p.processIdentifier
      self.read(o.fileHandleForReading, stdout: true)
      self.read(e.fileHandleForReading, stdout: false)
      self.queue.asyncAfter(deadline: .now() + self.timeout) {
        if self.status == .starting { self.timedOut = true; self.failAndTerminate() }
      }
      completion(self.status)
    }
  }

  public func stop(_ completion: @escaping @Sendable (Status) -> Void) {
    queue.async {
      self.stopRequested = true
      if self.status == .ready { self.sendShutdown() }
      completion(self.status)
    }
  }

  private func read(_ handle: FileHandle, stdout: Bool) {
    if stdout { stdoutReaderActive = true } else { stderrReaderActive = true }
    DispatchQueue.global(qos: .utility).async { [self] in
      while true {
        let bytes = handle.availableData
        self.queue.async {
          let key = stdout ? "DPM_TEST_DELAY_STDOUT_EOF" : "DPM_TEST_DELAY_STDERR_EOF"
          if bytes.isEmpty, let delay = self.testEnvironment[key].flatMap(Double.init) {
            self.queue.asyncAfter(deadline: .now() + max(0, delay)) { self.receive(bytes, stdout: stdout) }
          } else { self.receive(bytes, stdout: stdout) }
        }
        if bytes.isEmpty { break }
      }
      self.queue.async { if stdout { self.stdoutReaderActive = false } else { self.stderrReaderActive = false } }
    }
  }

  private func receive(_ bytes: Data, stdout: Bool) {
    if bytes.isEmpty {
      if stdout { stdoutEOF = true; if decoder.hasIncompleteFrame { failed = true } }
      else { stderrEOF = true }
      if terminalOutcome != nil { return }
      finishIfPossible(); return
    }
    if !stdout {
      let text = String(decoding: bytes, as: UTF8.self)
      let combined = stderrTail + text
      if combined.contains("EADDRINUSE") { portConflictDetected = true }
      stderrTail = String(combined.suffix(1024))
      return
    }
    guard !failed else { return }
    do {
      for frame in try decoder.append(bytes) {
        guard var session = protocolState else { throw FixtureControlError.invalidOrder }
        try session.acceptChild(frame); protocolState = session
        if frame.type == "hello" { helloSeen = true }
        if frame.type == "ready" { readySeen = true }
        if frame.type == "shutdown_complete" { received = frame.requestId }
        if !exited && session.state == .ready && status == .starting {
          status = .ready
          if stopRequested { sendShutdown() }
        } else if session.state == .terminal { complete = true }
      }
    } catch { protocolError = true; failAndTerminate() }
  }

  private func sendShutdown() {
    do {
      guard var session = protocolState, let input else { throw FixtureControlError.invalidOrder }
      let frame = try session.makeShutdown(requestId: UUID().uuidString)
      sent = frame.requestId
      protocolState = session; status = .shuttingDown
      let data = try frame.encoded()
      DispatchQueue.global(qos: .utility).async { [self] in
        do { try input.fileHandleForWriting.write(contentsOf: data); try input.fileHandleForWriting.close() }
        catch { self.queue.async { self.failAndTerminate() } }
      }
      queue.asyncAfter(deadline: .now() + timeout) {
        if self.status == .shuttingDown { self.timedOut = true; self.failAndTerminate() }
      }
    } catch { failAndTerminate() }
  }

  private func failAndTerminate() {
    failed = true; status = .unverified
    guard let process, process.isRunning else { return }
    process.terminate()
    queue.asyncAfter(deadline: .now() + .milliseconds(250)) {
      if self.process === process && process.isRunning { _ = kill(process.processIdentifier, SIGKILL) }
      self.queue.asyncAfter(deadline: .now() + 1) {
        guard !self.exited, let identity = self.protocolState else { return }
        self.publishTerminal(.terminationUnconfirmed(generation: identity.generation, instanceId: identity.instanceId, pid: process.processIdentifier))
      }
    }
  }

  private func finishIfPossible() {
    if exited && status != .shuttingDown { status = .unverified }
    guard exited, stdoutEOF, stderrEOF else { return }
    status = !failed && complete && exitCode == 0 ? .stoppedVerified : .unverified
    guard let identity = protocolState else { return }
    if status == .stoppedVerified, let exitCode {
      publishTerminal(.verified(generation: identity.generation, instanceId: identity.instanceId, exitCode: exitCode))
    } else {
      publishTerminal(.exitedUnverified(generation: identity.generation, instanceId: identity.instanceId, exitCode: exitCode))
    }
    process = nil; input = nil; output = nil; errors = nil
  }

  private func startDrainDeadlineIfNeeded() {
    guard exited, (!stdoutEOF || !stderrEOF), !drainDeadlineStarted else { return }
    drainDeadlineStarted = true
    queue.asyncAfter(deadline: .now() + timeout) { [self] in
      guard exited, (!stdoutEOF || !stderrEOF), terminalOutcome == nil, let identity = protocolState else { return }
      failed = true
      status = .unverified
      publishTerminal(.drainUnconfirmed(generation: identity.generation, instanceId: identity.instanceId,
        exitCode: exitCode, stdoutEOF: stdoutEOF, stderrEOF: stderrEOF))
    }
  }

  private func publishTerminal(_ result: TerminalOutcome) {
    guard terminalOutcome == nil else { return }
    terminalOutcome = result
    let observers = terminalObservers; terminalObservers.removeAll()
    observers.forEach { observer in DispatchQueue.global().async { observer(result) } }
  }
}
