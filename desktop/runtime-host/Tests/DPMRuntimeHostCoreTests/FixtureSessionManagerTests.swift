import Foundation
import Testing
@testable import DPMRuntimeHostCore

private func managerQAResources() throws -> (node: URL, fixture: URL) {
  let environment = ProcessInfo.processInfo.environment
  guard let path = environment["DPM_QA_NODE_PATH"], path.hasPrefix("/"),
        let nodeSHA256 = environment["DPM_QA_NODE_SHA256"] else {
    throw NSError(domain: "DPMRuntimeHostCoreTests", code: 1,
      userInfo: [NSLocalizedDescriptionKey: "Set DPM_QA_NODE_PATH and DPM_QA_NODE_SHA256 from a local QA config before running Node integration tests."])
  }
  let node = URL(fileURLWithPath: path)
  let fixture = try FixtureQAResources.bundledFixtureURL()
  try FixtureQAResources(node: node, fixture: fixture, nodeSHA256: nodeSHA256,
    fixtureSHA256: FixtureQAResources.fixtureSHA256).validate()
  return (node, fixture)
}
private func managerObservation(_ session: FixtureProcessSession) async -> FixtureProcessSession.Observation {
  await withCheckedContinuation { c in session.observe { c.resume(returning: $0) } }
}
private func managerObservation(_ manager: FixtureSessionManager) async -> FixtureProcessSession.Observation {
  await withCheckedContinuation { c in Task { await manager.observeSession { c.resume(returning: $0) } } }
}
private func managerUntil(_ manager: FixtureSessionManager, _ predicate: (FixtureProcessSession.Observation) -> Bool) async -> FixtureProcessSession.Observation {
  let end=Date().addingTimeInterval(5); var value=await managerObservation(manager)
  while !predicate(value) && Date()<end { try? await Task.sleep(for:.milliseconds(10)); value=await managerObservation(manager) }
  return value
}
private func managerUntil(_ session: FixtureProcessSession, _ test: (FixtureProcessSession.Observation) -> Bool) async -> FixtureProcessSession.Observation {
  let end = Date().addingTimeInterval(5); var value = await managerObservation(session)
  while !test(value) && Date() < end { try? await Task.sleep(for: .milliseconds(10)); value = await managerObservation(session) }
  return value
}

private actor ManagerStateProbe {
  private var values: [Int: [FixtureSessionManager.StateSnapshot]] = [:]
  func append(_ value: FixtureSessionManager.StateSnapshot, subscriber: Int) { values[subscriber, default: []].append(value) }
  func states(_ subscriber: Int) -> [FixtureSessionManager.StateSnapshot] { values[subscriber, default: []] }
}

private func captureManagerStates(_ stream: AsyncStream<FixtureSessionManager.StateSnapshot>, subscriber: Int,
  probe: ManagerStateProbe) -> Task<Void, Never> {
  Task {
    for await state in stream {
      await probe.append(state, subscriber: subscriber)
      if state.terminal != nil { break }
    }
  }
}

private func waitForManagerState(_ probe: ManagerStateProbe, subscriber: Int,
  _ predicate: @escaping (FixtureSessionManager.StateSnapshot) -> Bool) async -> FixtureSessionManager.StateSnapshot? {
  let deadline = Date().addingTimeInterval(5)
  while Date() < deadline {
    if let state = await probe.states(subscriber).first(where: predicate) { return state }
    try? await Task.sleep(for: .milliseconds(10))
  }
  return nil
}

private func isVerifiedTerminal(_ state: FixtureSessionManager.StateSnapshot) -> Bool {
  guard state.status == .stoppedVerified, case .verified? = state.terminal else { return false }
  return true
}

@Test(.timeLimit(.minutes(1))) func managerStateStreamPublishesAndCachesRealLifecycle() async throws {
  let (managerNode, managerFixture) = try managerQAResources()
  let manager = FixtureSessionManager(node: managerNode, fixture: managerFixture)
  let initial = await manager.currentState()
  #expect(initial.status == .notStarted && initial.terminal == nil)

  let probe = ManagerStateProbe()
  let first = captureManagerStates(await manager.stateUpdates(), subscriber: 1, probe: probe)
  let second = captureManagerStates(await manager.stateUpdates(), subscriber: 2, probe: probe)
  #expect(await manager.start() == .accepted(.starting))
  let readyEvidence = await managerUntil(manager) { $0.ready && $0.status == .ready }
  print("STATE_STREAM_READY_SOURCE pid=\(String(describing: readyEvidence.pid)) generation=\(String(describing: readyEvidence.generation)) instance=\(String(describing: readyEvidence.instanceId)) hello=\(readyEvidence.hello) ready=\(readyEvidence.ready)")
  #expect(readyEvidence.pid != nil && readyEvidence.hello && readyEvidence.ready && readyEvidence.running)
  let ready1 = await waitForManagerState(probe, subscriber: 1) { $0.status == .ready && $0.terminal == nil }
  let ready2 = await waitForManagerState(probe, subscriber: 2) { $0.status == .ready && $0.terminal == nil }
  #expect(ready1 != nil, "subscriber 1 missed Manager READY")
  #expect(ready2 != nil, "subscriber 2 missed Manager READY")

  let third = captureManagerStates(await manager.stateUpdates(), subscriber: 3, probe: probe)
  let ready3 = await waitForManagerState(probe, subscriber: 3) { $0.status == .ready && $0.terminal == nil }
  #expect(ready3 != nil, "subscriber 3 did not receive the current READY snapshot")
  first.cancel()

  let stopResult = await manager.stop()
  guard case let .verified(generation, instanceId, exitCode)? = stopResult else {
    Issue.record("Manager.stop did not return verified: \(String(describing: stopResult))")
    second.cancel(); third.cancel()
    return
  }
  let terminal2 = await waitForManagerState(probe, subscriber: 2, isVerifiedTerminal)
  let terminal3 = await waitForManagerState(probe, subscriber: 3, isVerifiedTerminal)
  #expect(terminal2?.terminal == stopResult && terminal3?.terminal == stopResult,
    "remaining subscribers did not receive the verified terminal")
  let processEnd = await managerUntil(manager) { $0.exited && $0.stdoutEOF && $0.stderrEOF }
  print("STATE_STREAM_TERMINAL pid=\(String(describing: processEnd.pid)) generation=\(generation) instance=\(instanceId) exit=\(String(describing: processEnd.exitCode)) sent=\(String(describing: processEnd.sent)) received=\(String(describing: processEnd.received)) stdoutEOF=\(processEnd.stdoutEOF) stderrEOF=\(processEnd.stderrEOF)")
  #expect(exitCode == 0 && processEnd.exited && processEnd.exitCode == 0)
  #expect(processEnd.sent != nil && processEnd.sent == processEnd.received)
  #expect(processEnd.stdoutEOF && processEnd.stderrEOF)

  let fourth = captureManagerStates(await manager.stateUpdates(), subscriber: 4, probe: probe)
  let terminal4 = await waitForManagerState(probe, subscriber: 4, isVerifiedTerminal)
  #expect(terminal4?.terminal == stopResult, "late subscriber did not receive cached verified terminal")
  try? await Task.sleep(for: .milliseconds(200))
  for subscriber in [2, 3, 4] {
    let observed = await probe.states(subscriber)
    #expect(observed.last.map(isVerifiedTerminal) == true, "subscriber \(subscriber) regressed after terminal: \(observed)")
  }
  print("STATE_STREAM_OBSERVATIONS", "1=cancelled", "2=\(await probe.states(2))", "3=\(await probe.states(3))", "4=\(await probe.states(4))")
  second.cancel(); third.cancel(); fourth.cancel()
  #expect(await manager.currentState().terminal == stopResult)
}

@Test(.timeLimit(.minutes(1))) func managerConcurrentCallersShareOneRealSession() async throws {
  let (managerNode, managerFixture) = try managerQAResources()
  let manager = FixtureSessionManager(node: managerNode, fixture: managerFixture)
  let starts = await withTaskGroup(of: FixtureSessionManager.StartResult.self, returning: [FixtureSessionManager.StartResult].self) { group in
    group.addTask { await manager.start() }; group.addTask { await manager.start() }
    var values: [FixtureSessionManager.StartResult] = []; for await value in group { values.append(value) }; return values
  }
  #expect(starts.count == 2)
  let ready = await managerUntil(manager) { $0.status == .ready || $0.status == .unverified }
  print("B1_A_READY", ready)
  #expect(ready.status == .ready && ready.ready && ready.running && ready.processCreationCount == 1)
  let outcome = await manager.stop()
  guard case let .verified(_, _, code)? = outcome else { Issue.record("manager did not deliver verified terminal"); return }
  #expect(code == 0)
  let ended = await managerObservation(manager)
  print("B1_A_END", ended)
  #expect(ended.exited && ended.exitCode == 0 && ended.stdoutEOF && ended.stderrEOF && ended.processCreationCount == 1)
  #expect(starts.filter { if case .accepted = $0 { return true }; return false }.count == 1)
  #expect(starts.filter { $0 == .rejectedAlreadyUsed }.count == 1)
}

@Test(.timeLimit(.minutes(1))) func managerExitPreparationRejectsStartUntilTerminal() async throws {
  let (managerNode, managerFixture) = try managerQAResources()
  let manager = FixtureSessionManager(node: managerNode, fixture: managerFixture)
  _ = await manager.start()
  let ready = await managerUntil(manager) { $0.status == .ready || $0.status == .unverified }
  #expect(ready.status == .ready && ready.ready)
  let pid = ready.pid
  let result = await manager.shutdownForAppExit()
  #expect(await manager.start() == .rejectedClosing)
  guard case let .verified(_, _, code)? = result else { Issue.record("exit preparation not verified"); return }
  #expect(code == 0)
  let ended = await managerObservation(manager)
  let managerEvidence = await manager.currentProcessEvidence()
  print("C3_C1_MANAGER_SHUTDOWN pid=\(String(describing: pid)) ready=\(ready.ready) termination=\(ended.exited) exitCode=\(String(describing: ended.exitCode)) stdoutEOF=\(ended.stdoutEOF) stderrEOF=\(ended.stderrEOF) sent=\(String(describing: ended.sent)) received=\(String(describing: ended.received)) terminal=\(String(describing: result))")
  #expect(pid != nil)
  #expect(ended.exited && ended.exitCode == 0 && ended.stdoutEOF && ended.stderrEOF)
  #expect(ended.sent != nil && ended.sent == ended.received)
  #expect(managerEvidence?.pid == pid && managerEvidence?.exited == true && managerEvidence?.exitCode == 0)
  #expect(managerEvidence?.stdoutEOF == true && managerEvidence?.stderrEOF == true)
  #expect(managerEvidence?.shutdownRequestSent != nil
    && managerEvidence?.shutdownRequestSent == managerEvidence?.shutdownRequestReceived)
}

@Test(.timeLimit(.minutes(1))) func managerPreservesAbnormalTerminalClassification() async throws {
  let (managerNode, managerFixture) = try managerQAResources()
  let manager = FixtureSessionManager(node: managerNode, fixture: managerFixture, timeout: 0.35,
    testEnvironment: ["DPM_FIXTURE_HANG_AFTER_COMPLETE":"1"])
  _ = await manager.start()
  let result = await manager.shutdownForAppExit()
  if case .verified? = result { Issue.record("timeout promoted to verified") }
  #expect(result != nil)
}

// Launch failure has no child termination or pipe EOF; app-exit coordination must still finish.
@Test(.timeLimit(.minutes(1))) func managerLaunchFailureCompletesExitPreparation() async throws {
  let managerFixture = try FixtureQAResources.bundledFixtureURL()
  let missingNode = FileManager.default.temporaryDirectory
    .appendingPathComponent("dpm-missing-node-\(UUID().uuidString)")
  let manager = FixtureSessionManager(node: missingNode, fixture: managerFixture)
  let startResult = await manager.start()
  guard case .accepted = startResult else {
    Issue.record("manager did not accept explicit launch attempt")
    return
  }
  let result = await manager.shutdownForAppExit()
  guard case let .launchFailed(generation, instanceId)? = result else {
    Issue.record("failed Process.run() did not produce launchFailed terminal result")
    return
  }
  #expect(generation == 1)
  #expect(!instanceId.isEmpty)
  let state = await manager.currentState()
  #expect(state.status == .unverified)
  #expect(state.terminal == result)
  #expect(await manager.start() == .rejectedClosing)
}

@Test(.timeLimit(.minutes(1))) func managerDrainDeadlineBoundsExitPreparation() async throws {
  let (managerNode, managerFixture) = try managerQAResources()
  let manager = FixtureSessionManager(node: managerNode, fixture: managerFixture, timeout: 0.3,
    testEnvironment: ["DPM_TEST_DELAY_STDERR_EOF": "2"])
  _ = await manager.start()
  let ready = await managerUntil(manager) { $0.status == .ready || $0.status == .unverified }
  #expect(ready.ready && ready.status == .ready)
  let start = Date()
  let result = await manager.shutdownForAppExit()
  let elapsed = Date().timeIntervalSince(start)
  let trace = await managerUntil(manager) { $0.exited }
  print("A2_P1_TEST_A pid=\(String(describing: trace.pid)) generation=\(String(describing: trace.generation)) instance=\(String(describing: trace.instanceId)) elapsed=\(elapsed) trace=\(trace) result=\(String(describing: result)) deterministicEOFDelay=true")
  guard case let .drainUnconfirmed(g, i, code, out, err)? = result else {
    Issue.record("expected drainUnconfirmed, got \(String(describing: result))")
    return
  }
  #expect(trace.exited && trace.exitCode == 0)
  #expect(g == trace.generation && i == trace.instanceId && code == 0)
  #expect(out && !err)
  #expect(elapsed < 1.5)
  let state = await manager.currentState()
  #expect(state.status == .unverified && state.terminal == result)
  #expect(state.status != .stoppedVerified)
  try? await Task.sleep(for: .seconds(2.1))
  let late = await manager.currentState()
  #expect(late == state, "late EOF changed latched outcome")
  let after = await managerObservation(manager)
  print("A2_P1_LATE_EOF", after)
}
