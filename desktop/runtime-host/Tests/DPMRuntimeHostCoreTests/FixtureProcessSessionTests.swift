import Foundation
import Testing
import Darwin
@testable import DPMRuntimeHostCore

private func explicitQARuntime() throws -> (node: URL, fixture: URL) {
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

private func observation(_ s: FixtureProcessSession) async -> FixtureProcessSession.Observation {
  await withCheckedContinuation { c in s.observe { c.resume(returning: $0) } }
}
private func until(_ s: FixtureProcessSession, _ predicate: (FixtureProcessSession.Observation) -> Bool) async -> FixtureProcessSession.Observation {
  let end = Date().addingTimeInterval(4)
  var value = await observation(s)
  while !predicate(value) && Date() < end {
    try? await Task.sleep(for: .milliseconds(10))
    value = await observation(s)
  }
  return value
}
private func terminal(_ s: FixtureProcessSession) async -> FixtureProcessSession.TerminalOutcome {
  await withCheckedContinuation { c in s.observeTerminal { c.resume(returning: $0) } }
}

@Test(.timeLimit(.minutes(1))) func persistentFixtureRealProcess() async throws {
  let (node, fixture) = try explicitQARuntime()
  let s = FixtureProcessSession(node: node, fixture: fixture, timeout: 2)
  let first = await withCheckedContinuation { c in s.start { c.resume(returning: $0) } }
  #expect(first == .starting)
  let ready = await until(s) { $0.status == .ready || $0.status == .unverified }
  print("READY", ready)
  #expect(ready.hello && ready.ready && ready.status == .ready)
  let begin = Date()
  try? await Task.sleep(for: .milliseconds(350))
  let held = await observation(s)
  print("HELD seconds=\(Date().timeIntervalSince(begin))", held)
  #expect(held.running && held.sent == nil && held.status == .ready)
  if let pid = held.pid { #expect(kill(pid, 0) == 0) } else { Issue.record("missing PID") }
  await Task.detached {
    await withCheckedContinuation { c in s.stop { _ in c.resume() } }
  }.value
  let stopped = await until(s) { $0.exited && $0.stdoutEOF && $0.stderrEOF }
  print("STOPPED", stopped)
  #expect(stopped.status == .stoppedVerified)
  #expect(stopped.sent != nil && stopped.sent == stopped.received)
  #expect(stopped.exited && stopped.exitCode == 0 && stopped.stdoutEOF && stopped.stderrEOF)
  #expect(!stopped.protocolError && !stopped.timedOut)
  if !stopped.exited {
    s.abortForTesting()
    let cleanup = await until(s) { $0.exited }
    print("CLEANUP", cleanup)
    #expect(cleanup.exited, "fixture PID termination unconfirmed")
  }
}

@Test(.timeLimit(.minutes(1))) func abnormalExitRevokesReady() async throws {
  let (node, fixture) = try explicitQARuntime()
  let s = FixtureProcessSession(node: node, fixture: fixture, timeout: 2, testEnvironment: ["DPM_FIXTURE_EXIT_AFTER_READY":"1"])
  await withCheckedContinuation { c in s.start { _ in c.resume() } }
  let x = await until(s) { $0.exited && $0.stdoutEOF && $0.stderrEOF }
  print("A4_TEST_A", x)
  #expect(x.ready && x.exitCode == 73 && x.status == .unverified && x.exited && x.stdoutEOF && x.stderrEOF && x.status != .stoppedVerified)
}

@Test(.timeLimit(.minutes(1))) func shutdownTimeoutTerminatesFixture() async throws {
  let (node, fixture) = try explicitQARuntime()
  let s = FixtureProcessSession(node: node, fixture: fixture, timeout: 0.4, testEnvironment: ["DPM_FIXTURE_HANG_AFTER_COMPLETE":"1"])
  await withCheckedContinuation { c in s.start { _ in c.resume() } }
  let r = await until(s) { $0.status == .ready || $0.status == .unverified }
  #expect(r.status == .ready)
  await Task.detached { await withCheckedContinuation { c in s.stop { _ in c.resume() } } }.value
  let x = await until(s) { $0.exited && $0.stdoutEOF && $0.stderrEOF }
  print("A4_TEST_B", x)
  #expect(x.sent != nil && x.received == x.sent && x.timedOut && x.exited && x.stdoutEOF && x.stderrEOF && x.status == .unverified)
}

@Test(.timeLimit(.minutes(1))) func concurrentStartsCreateOneFixtureProcess() async throws {
  let (node, fixture) = try explicitQARuntime()
  let s = FixtureProcessSession(node: node, fixture: fixture, timeout: 3)
  actor StartBarrier {
    var continuations: [CheckedContinuation<Void, Never>] = []
    func wait() async {
      await withCheckedContinuation { c in
        continuations.append(c)
        if continuations.count == 12 { let all = continuations; continuations.removeAll(); all.forEach { $0.resume() } }
      }
    }
  }
  let barrier = StartBarrier()
  await withTaskGroup(of: Void.self) { group in
    for _ in 0..<12 {
      group.addTask {
        await barrier.wait()
        await withCheckedContinuation { c in s.start { _ in c.resume() } }
      }
    }
    await group.waitForAll()
  }
  let ready = await until(s) { $0.status == .ready || $0.status == .unverified }
  print("A5_CONCURRENT_READY", ready)
  #expect(ready.status == .ready && ready.ready && ready.running)
  #expect(ready.processCreationCount == 1)
  await withCheckedContinuation { c in s.stop { _ in c.resume() } }
  let done = await until(s) { $0.exited && $0.stdoutEOF && $0.stderrEOF }
  print("A5_CONCURRENT_STOP", done)
  #expect(done.status == .stoppedVerified && done.exitCode == 0 && done.stdoutEOF && done.stderrEOF)
  if !done.exited { s.abortForTesting(); #expect((await until(s) { $0.exited }).exited) }
}

@Test(.timeLimit(.minutes(1))) func terminalObserverReceivesVerifiedExactlyOnce() async throws {
  let (node, fixture) = try explicitQARuntime()
  let s=FixtureProcessSession(node:node,fixture:fixture,timeout:2)
  await withCheckedContinuation { c in s.start { _ in c.resume() } }
  let r=await until(s){$0.status == .ready || $0.status == .unverified}; #expect(r.status == .ready)
  let a=Task { await terminal(s) }, b=Task { await terminal(s) }
  await Task.detached { await withCheckedContinuation { c in s.stop { _ in c.resume() } } }.value
  let x=await a.value, y=await b.value
  print("B0_A pid=\(String(describing:r.pid)) generation=\(String(describing:r.generation)) instance=\(String(describing:r.instanceId)) outcome=\(x)")
  #expect(x == y)
  if case let .verified(g,i,code)=x { #expect(g == r.generation && i == r.instanceId && code == 0) } else { Issue.record("not verified") }
  let late=await terminal(s); #expect(late == x)
  let done=await observation(s); #expect(done.received == done.sent && done.stdoutEOF && done.stderrEOF)
}

@Test(.timeLimit(.minutes(1))) func terminalObserverReceivesTimedOutExitAsUnverified() async throws {
  let (node, fixture) = try explicitQARuntime()
  let s=FixtureProcessSession(node:node,fixture:fixture,timeout:0.35,testEnvironment:["DPM_FIXTURE_HANG_AFTER_COMPLETE":"1"])
  await withCheckedContinuation { c in s.start { _ in c.resume() } }
  let r=await until(s){$0.status == .ready || $0.status == .unverified}; #expect(r.ready)
  let result=Task { await terminal(s) }
  await withCheckedContinuation { c in s.stop { _ in c.resume() } }
  let outcome=await result.value, done=await until(s){$0.exited && $0.stdoutEOF && $0.stderrEOF}
  print("B0_B pid=\(String(describing:done.pid)) outcome=\(outcome) trace=\(done)")
  if case .verified=outcome { Issue.record("timeout falsely verified") }
  #expect(done.timedOut && done.exited && done.stdoutEOF && done.stderrEOF && done.status == .unverified)
}

@Test(.timeLimit(.minutes(1))) func terminalObserversAreDeliveredExactlyOnceIncludingLateRegistrations() async throws {
  actor Counts {
    var values: [Int:Int] = [:]
    var waiters: [CheckedContinuation<Void,Never>] = []
    func hit(_ id:Int, expected:Int) { values[id,default:0] += 1; if values.count == expected { let ws=waiters; waiters=[]; ws.forEach{$0.resume()} } }
    func waitFor(_ expected:Int) async { if values.count == expected { return }; await withCheckedContinuation { waiters.append($0) } }
    func snapshot() -> [Int:Int] { values }
  }
  let (node, fixture) = try explicitQARuntime()
  let s=FixtureProcessSession(node:node,fixture:fixture,timeout:2), counts=Counts()
  await withCheckedContinuation { c in s.start { _ in c.resume() } }
  let ready=await until(s){$0.status == .ready || $0.status == .unverified}; #expect(ready.status == .ready)
  for id in 0..<6 { s.observeTerminal { _ in Task { await counts.hit(id, expected: 12) } } }
  await withCheckedContinuation { c in s.stop { _ in c.resume() } }
  let first=Task { await terminal(s) }
  let result=await first.value
  if case .verified=result {} else { Issue.record("expected verified") }
  for id in 6..<12 { s.observeTerminal { late in #expect(late == result); Task { await counts.hit(id, expected: 12) } } }
  await counts.waitFor(12)
  try? await Task.sleep(for:.milliseconds(150))
  let actual=await counts.snapshot()
  print("B0_C_OBSERVERS", actual, "result", result)
  #expect(actual.count == 12 && actual.values.allSatisfy{$0 == 1})
  let repeatCheck=await terminal(s); #expect(repeatCheck == result)
  try? await Task.sleep(for:.milliseconds(100))
  #expect(await counts.snapshot() == actual)
}
