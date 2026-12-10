import Foundation
import CoreFoundation

public enum FixtureLifecycleError: Error, Equatable {
  case invalidFrame, oversizedFrame, sequenceMismatch, identityMismatch
  case unexpectedFrame, acknowledgementMissing, exitFailure(Int32), eofMissing, timedOut
}

/// Length-prefixed JSON codec and clean-shutdown evidence reducer for the
/// inert Node fixture. It has no MCP or business-service integration.
public enum FixtureFrameCodec {
  public static let maximumFrameBytes = 4_096

  public static func encode(_ object: [String: Any]) throws -> Data {
    let payload = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    guard !payload.isEmpty, payload.count <= maximumFrameBytes, payload.count <= Int(UInt32.max) else {
      throw FixtureLifecycleError.oversizedFrame
    }
    var size = UInt32(payload.count).bigEndian
    var result = Data(bytes: &size, count: 4)
    result.append(payload)
    return result
  }

  public static func decode(_ frame: Data) throws -> [String: Any] {
    guard frame.count >= 5 else { throw FixtureLifecycleError.invalidFrame }
    let size = frame.prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    guard size > 0, size <= maximumFrameBytes else { throw FixtureLifecycleError.oversizedFrame }
    guard frame.count == Int(size) + 4,
          let value = try? JSONSerialization.jsonObject(with: frame.dropFirst(4)),
          let object = value as? [String: Any] else { throw FixtureLifecycleError.invalidFrame }
    return object
  }
}

public struct FixtureShutdownProof: Equatable, Sendable {
  public let result: String
  public let sequence: UInt64

  /// Clean requires exactly the expected ACK, successful process exit, and
  /// observed stdout EOF. Missing or conflicting evidence fails closed.
  public static func assess(ack: [String: Any]?, exitCode: Int32?, stdoutEOF: Bool,
                            generation: String, instanceId: String, timedOut: Bool = false) throws -> FixtureShutdownProof {
    guard !timedOut else { throw FixtureLifecycleError.timedOut }
    guard stdoutEOF else { throw FixtureLifecycleError.eofMissing }
    guard let exitCode else { throw FixtureLifecycleError.exitFailure(-1) }
    guard exitCode == 0 else { throw FixtureLifecycleError.exitFailure(exitCode) }
    guard let ack else { throw FixtureLifecycleError.acknowledgementMissing }
    guard Set(ack.keys) == Set(["type", "generation", "instanceId", "sequence", "result"]),
          let type = ack["type"] as? String, type == "shutdown_ack",
          let gotGeneration = ack["generation"] as? String,
          let gotInstance = ack["instanceId"] as? String else { throw FixtureLifecycleError.unexpectedFrame }
    guard gotGeneration == generation, gotInstance == instanceId else { throw FixtureLifecycleError.identityMismatch }
    guard let sequence = ack["sequence"] as? NSNumber,
          CFGetTypeID(sequence) != CFBooleanGetTypeID(), sequence.uint64Value == 1,
          let result = ack["result"] as? String, result == "FIXTURE_CLEAN_SHUTDOWN" else {
      throw FixtureLifecycleError.sequenceMismatch
    }
    return FixtureShutdownProof(result: result, sequence: 1)
  }
}
