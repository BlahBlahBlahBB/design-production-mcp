import Foundation

public struct FixtureProcessEvidence: Sendable, Equatable {
  public let pid: Int32?
  public let exited: Bool
  public let exitCode: Int32?
  public let terminationReason: String?
  public let stdoutEOF: Bool
  public let stderrEOF: Bool
  public let helloSeen: Bool
  public let readySeen: Bool
  public let stderrTail: String
  public let shutdownRequestSent: String?
  public let shutdownRequestReceived: String?
  public let portConflictDetected: Bool
}

/// One-shot owner for a single QA fixture session. Construction never launches Node.
public actor FixtureSessionManager {
  public enum StartResult: Sendable, Equatable { case accepted(FixtureProcessSession.Status), rejectedClosing, rejectedAlreadyUsed }
  public enum TerminalResult: Sendable, Equatable {
    case verified(generation: UInt64, instanceId: String, exitCode: Int32)
    case exitedUnverified(generation: UInt64, instanceId: String, exitCode: Int32?)
    case terminationUnconfirmed(generation: UInt64, instanceId: String, pid: Int32?)
    case launchFailed(generation: UInt64, instanceId: String)
    case drainUnconfirmed(generation: UInt64, instanceId: String, exitCode: Int32?, stdoutEOF: Bool, stderrEOF: Bool)
  }

  public struct StateSnapshot: Sendable, Equatable {
    public let status: FixtureProcessSession.Status
    public let terminal: TerminalResult?
  }
  private var snapshot = StateSnapshot(status: .notStarted, terminal: nil)
  private var revision: UInt64 = 0
  private var subscribers: [UUID: AsyncStream<StateSnapshot>.Continuation] = [:]

  public func currentState() -> StateSnapshot { snapshot }
  /// Returns the PID of this manager's one owned fixture process, if one was created.
  /// The value is diagnostic evidence only and does not imply the process is still running.
  public func currentProcessIdentifier() async -> Int32? {
    guard let session else { return nil }
    return await withCheckedContinuation { continuation in
      session.observe { observation in continuation.resume(returning: observation.pid) }
    }
  }

  public func currentProcessEvidence() async -> FixtureProcessEvidence? {
    guard let session else { return nil }
    return await withCheckedContinuation { continuation in
      session.observe { observation in
        continuation.resume(returning: FixtureProcessEvidence(pid: observation.pid, exited: observation.exited,
          exitCode: observation.exitCode, terminationReason: observation.terminationReason, stdoutEOF: observation.stdoutEOF, stderrEOF: observation.stderrEOF,
          helloSeen: observation.hello, readySeen: observation.ready, stderrTail: observation.stderrTail,
          shutdownRequestSent: observation.sent, shutdownRequestReceived: observation.received,
          portConflictDetected: observation.portConflictDetected))
      }
    }
  }

  public func stateUpdates() -> AsyncStream<StateSnapshot> {
    let id = UUID()
    let (stream, continuation) = AsyncStream<StateSnapshot>.makeStream()
    subscribers[id] = continuation
    continuation.yield(snapshot)
    continuation.onTermination = { [weak self] _ in Task { await self?.removeSubscriber(id) } }
    return stream
  }
  private func removeSubscriber(_ id: UUID) { subscribers.removeValue(forKey: id) }
  private func publish(_ state: StateSnapshot) {
    snapshot = state
    for observer in subscribers.values { observer.yield(state) }
  }
  private func acceptStatus(_ next: UInt64, _ status: FixtureProcessSession.Status) {
    guard terminal == nil, next > revision else { return }
    revision = next
    // Verification is published only from the terminal outcome.
    guard status != .stoppedVerified else { return }
    publish(StateSnapshot(status: status, terminal: nil))
  }

  private let node: URL
  private let fixture: URL
  private let timeout: TimeInterval
  private let testEnvironment: [String: String]
  private var session: FixtureProcessSession?
  private var closing = false
  private var terminal: FixtureProcessSession.TerminalOutcome?
  private var terminalWaiters: [CheckedContinuation<FixtureProcessSession.TerminalOutcome, Never>] = []

  public init(node: URL, fixture: URL, timeout: TimeInterval = 3, testEnvironment: [String: String] = [:]) {
    self.node = node; self.fixture = fixture; self.timeout = timeout; self.testEnvironment = testEnvironment
  }

  public func start() async -> StartResult {
    guard !closing else { return .rejectedClosing }
    guard session == nil else { return .rejectedAlreadyUsed }
    let owned = FixtureProcessSession(node: node, fixture: fixture, timeout: timeout, testEnvironment: testEnvironment)
    session = owned
    owned.observeStatus { [weak self] revision, status in
      Task { await self?.acceptStatus(revision, status) }
    }
    owned.observeTerminal { [weak self] outcome in
      Task { await self?.acceptTerminal(outcome) }
    }
    let state = await withCheckedContinuation { continuation in
      owned.start { continuation.resume(returning: $0) }
    }
    return .accepted(state)
  }

  public func stop() async -> TerminalResult? {
    guard let session else { return terminal.map(Self.map) }
    closing = true
    session.stop { _ in }
    return await waitForTerminal()
  }

  public func shutdownForAppExit() async -> TerminalResult? {
    closing = true
    guard let session else { return terminal.map(Self.map) }
    session.stop { _ in }
    return await waitForTerminal()
  }

  public func currentSessionIdentity() -> (generation: UInt64?, instanceId: String?)? {
    guard session != nil, let terminal else { return nil }
    switch terminal {
    case let .verified(g, i, _), let .exitedUnverified(g, i, _): return (g, i)
    case let .terminationUnconfirmed(g, i, _): return (g, i)
    case let .launchFailed(g, i): return (g, i)
    case let .drainUnconfirmed(g, i, _, _, _): return (g, i)
    }
  }

  func observeSession(_ completion: @escaping @Sendable (FixtureProcessSession.Observation) -> Void) {
    guard let session else { return }
    session.observe(completion)
  }

  private func acceptTerminal(_ outcome: FixtureProcessSession.TerminalOutcome) {
    guard terminal == nil else { return }
    terminal = outcome
    let result = Self.map(outcome)
    let status: FixtureProcessSession.Status
    if case .verified = result { status = .stoppedVerified } else { status = .unverified }
    publish(StateSnapshot(status: status, terminal: result))
    let waiters = terminalWaiters; terminalWaiters.removeAll()
    waiters.forEach { $0.resume(returning: outcome) }
  }

  private func waitForTerminal() async -> TerminalResult? {
    if let terminal { return Self.map(terminal) }
    let raw = await withCheckedContinuation { (c: CheckedContinuation<FixtureProcessSession.TerminalOutcome, Never>) in terminalWaiters.append(c) }
    return Self.map(raw)
  }

  private static func map(_ value: FixtureProcessSession.TerminalOutcome) -> TerminalResult {
    switch value {
    case let .verified(g, i, c): .verified(generation: g, instanceId: i, exitCode: c)
    case let .exitedUnverified(g, i, c): .exitedUnverified(generation: g, instanceId: i, exitCode: c)
    case let .terminationUnconfirmed(g, i, p): .terminationUnconfirmed(generation: g, instanceId: i, pid: p)
    case let .launchFailed(g, i): .launchFailed(generation: g, instanceId: i)
    case let .drainUnconfirmed(g, i, c, out, err): .drainUnconfirmed(generation: g, instanceId: i, exitCode: c, stdoutEOF: out, stderrEOF: err)
    }
  }
}
