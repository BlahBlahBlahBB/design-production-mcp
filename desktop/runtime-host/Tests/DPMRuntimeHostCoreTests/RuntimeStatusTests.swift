import Foundation
import Testing
@testable import DPMRuntimeHostCore

struct RuntimeStatusTests {
  private func payload(_ fields: [String: Any]) throws -> Data {
    try JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])
  }

  private func fields(status: String = "CONTROL_READY", sequence: Int = 1,
                      instanceId: String = "instance-A", simulated: Bool = true,
                      schemaVersion: Int = 1, proof: String = "NOT_PROVIDED",
                      detail: String = "offline fixture") -> [String: Any] {
    ["schemaVersion": schemaVersion, "instanceId": instanceId, "sequence": sequence,
     "status": status, "simulated": simulated, "shutdownEvidence": proof, "detail": detail]
  }

  @Test func decodesVersionedMessageAndClearlyMarksSimulation() throws {
    let message = try RuntimeStatusMessage.decode(payload(fields()))
    #expect(message.status == .controlReady)
    #expect(message.simulated)
    let snapshot = try RuntimeStatusSnapshot(status: message.status, instanceId: message.instanceId,
      sequence: message.sequence, simulated: message.simulated,
      shutdownEvidence: message.shutdownEvidence, detail: message.detail)
    #expect(snapshot.displayLabel.contains("模拟"))
    #expect(snapshot.displayLabel.contains("非真实服务就绪"))
    #expect(try RuntimeStatusMessage.decode(message.encoded()) == message)
  }

  @Test func rejectsMissingAndUnexpectedFields() throws {
    var missing = fields(); missing.removeValue(forKey: "sequence")
    do { _ = try RuntimeStatusMessage.decode(payload(missing)); Issue.record("missing field accepted") }
    catch { #expect(error as? RuntimeProtocolError == .invalidFields) }
    var extra = fields(); extra["accessToken"] = "do-not-accept"
    do { _ = try RuntimeStatusMessage.decode(payload(extra)); Issue.record("unexpected field accepted") }
    catch { #expect(error as? RuntimeProtocolError == .invalidFields) }
  }

  @Test func rejectsUnsupportedSchemaAndOversizedMessage() throws {
    do { _ = try RuntimeStatusMessage.decode(payload(fields(schemaVersion: 2))); Issue.record("schema accepted") }
    catch { #expect(error as? RuntimeProtocolError == .invalidSchemaVersion) }
    do { _ = try RuntimeStatusMessage.decode(Data(repeating: 32, count: 4_097)); Issue.record("oversized payload accepted") }
    catch { #expect(error as? RuntimeProtocolError == .oversizedMessage) }
  }

  @Test func rejectsDuplicateAndOutOfOrderSequences() throws {
    var reducer = try RuntimeStatusReducer(expectedInstanceId: "instance-A")
    try reducer.accept(payload(fields(sequence: 5)))
    for sequence in [5, 4] {
      do { try reducer.accept(payload(fields(sequence: sequence))); Issue.record("non-increasing sequence accepted") }
      catch { #expect(error as? RuntimeProtocolError == .sequenceNotIncreasing) }
    }
  }

  @Test func rejectsMismatchedInstance() throws {
    var reducer = try RuntimeStatusReducer(expectedInstanceId: "instance-A")
    do { try reducer.accept(payload(fields(instanceId: "instance-B"))); Issue.record("wrong instance accepted") }
    catch { #expect(error as? RuntimeProtocolError == .instanceMismatch) }
  }

  @Test func channelLossMakesStateStaleWithoutShutdownProof() throws {
    var reducer = try RuntimeStatusReducer(expectedInstanceId: "instance-A")
    try reducer.accept(payload(fields()))
    reducer.channelLost()
    #expect(reducer.snapshot.status == .stale)
    #expect(reducer.snapshot.shutdownEvidence == .notProvided)
    #expect(reducer.snapshot.detail.contains("未验证"))
  }

  @Test func unknownCannotBeClearedByLaterControlReady() throws {
    var reducer = try RuntimeStatusReducer(expectedInstanceId: "instance-A")
    try reducer.accept(payload(fields(status: "UNKNOWN", sequence: 1)))
    try reducer.accept(payload(fields(status: "CONTROL_READY", sequence: 2)))
    #expect(reducer.snapshot.status == .unknown)
    #expect(reducer.snapshot.shutdownEvidence == .notProvided)
    #expect(reducer.snapshot.detail.contains("恢复证明"))
  }

  @Test func readyRequiresSimulationAndShutdownCannotBeInferred() throws {
    do { _ = try RuntimeStatusMessage(instanceId: "instance-A", sequence: 1,
      status: .controlReady, simulated: false); Issue.record("unsimulated ready accepted") }
    catch { #expect(error as? RuntimeProtocolError == .invalidValue) }
    var reducer = try RuntimeStatusReducer(expectedInstanceId: "instance-A")
    try reducer.accept(payload(fields(status: "RUNTIME_STOPPED", sequence: 1)))
    #expect(reducer.snapshot.status == .stopped)
    #expect(reducer.snapshot.shutdownEvidence == .notProvided)
    do { _ = try RuntimeStatusMessage(instanceId: "instance-A", sequence: 2,
      status: .unknown, simulated: true, shutdownEvidence: .verifiedTerminal); Issue.record("invalid proof accepted") }
    catch { #expect(error as? RuntimeProtocolError == .invalidValue) }
  }

  @Test func diagnosticsRedactCredentialLikeText() throws {
    let unsafeForFixture = RuntimeStatusSnapshot(status: .failed, instanceId: nil, sequence: nil,
      simulated: true, shutdownEvidence: .notProvided, detail: "failure after Bearer super-secret-value")
    let data = try RuntimeStatusDiagnostics.json(for: unsafeForFixture)
    let text = String(decoding: data, as: UTF8.self)
    #expect(!text.contains("super-secret-value"))
    #expect(text.contains("[REDACTED]"))
    #expect(!text.contains("accessToken"))
    do { _ = try RuntimeStatusMessage(instanceId: "instance-A", sequence: 1,
      status: .failed, simulated: true, detail: "api_key=secret"); Issue.record("credential detail accepted") }
    catch { #expect(error as? RuntimeProtocolError == .invalidValue) }
  }
}
