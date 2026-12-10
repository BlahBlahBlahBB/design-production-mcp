import Foundation
import Testing
@testable import DPMRuntimeHostCore

@Test func controlStreamHandlesSplitAndCombinedFrames() throws {
  let hello = try FixtureControlFrame(instanceId: "i", generation: 1, sequence: 1, type: "hello").encoded()
  let ready = try FixtureControlFrame(instanceId: "i", generation: 1, sequence: 2, type: "ready").encoded()
  var decoder = FixtureControlStreamDecoder()
  #expect(try decoder.append(Data(hello.prefix(3))).isEmpty)
  #expect(decoder.hasIncompleteFrame)
  let frames = try decoder.append(Data(hello.dropFirst(3)) + ready)
  #expect(frames.map(\.type) == ["hello", "ready"])
  #expect(!decoder.hasIncompleteFrame)
  #expect(throws: FixtureControlError.invalidFrame) { try decoder.append(Data([0, 0, 0, 0])) }
}

@Test func controlProtocolRequiresAllEnvelopeFieldsAndIndependentSequences() throws {
  let missing: [String: Any] = ["instanceId":"i", "generation":1, "sequence":1, "type":"hello"]
  let bytes = try FixtureFrameCodec.encode(missing)
  #expect(throws: FixtureControlError.self) { try FixtureControlFrame.decode(bytes) }
  #expect(throws: FixtureLifecycleError.self) { try FixtureFrameCodec.decode(Data([0, 0, 0, 12, 123, 34, 116, 121, 112, 101, 34, 58, 34, 104, 101, 108])) }
  let fractional = try FixtureFrameCodec.encode(["schemaVersion":1.5, "instanceId":"i", "generation":1, "sequence":1, "type":"hello"])
  #expect(throws: FixtureControlError.self) { try FixtureControlFrame.decode(fractional) }
  var session = FixtureControlSession(instanceId: "i", generation: 1)
  #expect(throws: FixtureControlError.self) { try session.acceptChild(FixtureControlFrame(instanceId:"i", generation:1, sequence:1, type:"ready")) }
  try session.acceptChild(FixtureControlFrame(instanceId:"i", generation:1, sequence:1, type:"hello"))
  try session.acceptChild(FixtureControlFrame(instanceId:"i", generation:1, sequence:2, type:"ready"))
  let shutdown = try session.makeShutdown(requestId:"request-1")
  #expect(shutdown.sequence == 1)
  #expect(shutdown.requestId == "request-1")
  #expect(throws: FixtureControlError.self) { try session.acceptChild(FixtureControlFrame(instanceId:"i", generation:1, sequence:3, type:"shutdown_complete", requestId:"forged")) }
  #expect(throws: FixtureControlError.self) { try session.acceptChild(FixtureControlFrame(instanceId:"i", generation:2, sequence:3, type:"shutdown_complete", requestId:"request-1")) }
  try session.acceptChild(FixtureControlFrame(instanceId:"i", generation:1, sequence:3, type:"shutdown_complete", requestId:"request-1"))
  #expect(session.state == .terminal)
  #expect(throws: FixtureControlError.self) { try session.acceptChild(FixtureControlFrame(instanceId:"i", generation:1, sequence:4, type:"ready")) }
}

@Test func lateOldGenerationCallbackCannotRestoreCurrentReadyState() throws {
  var current = FixtureControlSession(instanceId:"current-instance", generation:2)
  try current.acceptChild(FixtureControlFrame(instanceId:"current-instance", generation:2, sequence:1, type:"hello"))
  try current.acceptChild(FixtureControlFrame(instanceId:"current-instance", generation:2, sequence:2, type:"ready"))
  let before = current.state
  let oldCallback = FixtureControlFrame(instanceId:"old-instance", generation:1, sequence:2, type:"ready")
  #expect(throws: FixtureControlError.self) { try current.acceptChild(oldCallback) }
  #expect(current.state == before && current.state == .ready)
}

@Test func fixtureControllerObservesRealProcessAndNeverPromotesBusinessState() throws {
  guard let nodePath = ProcessInfo.processInfo.environment["PATH"]?.split(separator:":").map({String($0)+"/node"}).first(where: FileManager.default.isExecutableFile(atPath:)) else { Issue.record("node missing"); return }
  let controller = FixtureControlController(nodeExecutable:URL(fileURLWithPath:nodePath))
  let trace = try controller.run(stderrBytes:262_144)
  print("D2B2_CONTROL_TRACE generation=\(trace.generation) instance=\(trace.instanceId) ready=\(trace.readyObserved) complete=\(trace.shutdownCompleteObserved) terminated=\(trace.processTerminated) exit=\(String(describing:trace.exitCode)) stdoutEOF=\(trace.stdoutEOF) stderrEOF=\(trace.stderrEOF) stderrBytes=\(trace.stderrBytes) timeout=\(trace.timedOut)")
  #expect(trace.readyObserved && trace.shutdownCompleteObserved)
  #expect(trace.cleanFixtureShutdown)
  #expect(trace.stderrBytes == 262_144 && trace.stderrEOF)
  #expect(!trace.mcpConnected && !trace.businessReady && !trace.ownerVerified && !trace.businessUnknownCleared)
  let timeout = try controller.run(timeout:0.05, stallBeforeReady:true)
  #expect(timeout.timedOut)
  #expect(!timeout.readyObserved)
  #expect(!timeout.controlReady)
  #expect(!timeout.cleanFixtureShutdown)
}
