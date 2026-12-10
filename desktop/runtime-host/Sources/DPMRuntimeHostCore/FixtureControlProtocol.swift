import Foundation
import CoreFoundation

public enum FixtureControlError: Error, Equatable {
  case invalidFrame, missingField(String), invalidField(String), unexpectedType(String)
  case invalidOrder, sequenceMismatch, identityMismatch, requestMismatch, terminal
}

/// Incremental framing shared by fixture process consumers.
public struct FixtureControlStreamDecoder: Sendable {
  private var buffer = Data()
  public init() {}
  public var hasIncompleteFrame: Bool { !buffer.isEmpty }

  public mutating func append(_ bytes: Data) throws -> [FixtureControlFrame] {
    buffer.append(bytes)
    var frames: [FixtureControlFrame] = []
    while buffer.count >= 4 {
      let length = buffer.prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
      guard length > 0, length <= UInt32(FixtureFrameCodec.maximumFrameBytes) else { throw FixtureControlError.invalidFrame }
      guard buffer.count >= Int(length) + 4 else { break }
      let bytes = Data(buffer.prefix(Int(length) + 4))
      buffer.removeFirst(Int(length) + 4)
      frames.append(try FixtureControlFrame.decode(bytes))
    }
    return frames
  }
}

public struct FixtureControlFrame: Sendable, Equatable {
  public let schemaVersion: Int
  public let instanceId: String
  public let generation: UInt64
  public let sequence: UInt64
  public let type: String
  public let requestId: String?

  public init(schemaVersion: Int = 1, instanceId: String, generation: UInt64, sequence: UInt64,
              type: String, requestId: String? = nil) {
    self.schemaVersion = schemaVersion; self.instanceId = instanceId; self.generation = generation
    self.sequence = sequence; self.type = type; self.requestId = requestId
  }

  public func encoded() throws -> Data {
    var object: [String: Any] = ["schemaVersion": schemaVersion, "instanceId": instanceId,
      "generation": generation, "sequence": sequence, "type": type]
    if let requestId { object["requestId"] = requestId }
    let payload = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    guard !payload.isEmpty, payload.count <= FixtureFrameCodec.maximumFrameBytes else { throw FixtureControlError.invalidFrame }
    var size = UInt32(payload.count).bigEndian
    var frame = Data(bytes: &size, count: 4); frame.append(payload); return frame
  }

  public static func decode(_ bytes: Data) throws -> FixtureControlFrame {
    let object = try FixtureFrameCodec.decode(bytes)
    for key in ["schemaVersion", "instanceId", "generation", "sequence", "type"] where object[key] == nil {
      throw FixtureControlError.missingField(key)
    }
    guard let schema = object["schemaVersion"] as? NSNumber, CFGetTypeID(schema) != CFBooleanGetTypeID(), schema.doubleValue == 1 else { throw FixtureControlError.invalidField("schemaVersion") }
    guard let instance = object["instanceId"] as? String, !instance.isEmpty,
          let generation = object["generation"] as? NSNumber, CFGetTypeID(generation) != CFBooleanGetTypeID(),
          let sequence = object["sequence"] as? NSNumber, CFGetTypeID(sequence) != CFBooleanGetTypeID(),
          generation.doubleValue > 0, generation.doubleValue.rounded(.towardZero) == generation.doubleValue,
          sequence.doubleValue > 0, sequence.doubleValue.rounded(.towardZero) == sequence.doubleValue,
          let type = object["type"] as? String, !type.isEmpty else { throw FixtureControlError.invalidField("identity/sequence/type") }
    let request = object["requestId"] as? String
    if object["requestId"] != nil && (request == nil || request?.isEmpty == true) { throw FixtureControlError.invalidField("requestId") }
    guard Set(object.keys).isSubset(of: Set(["schemaVersion", "instanceId", "generation", "sequence", "type", "requestId"])) else { throw FixtureControlError.invalidFrame }
    return FixtureControlFrame(schemaVersion: schema.intValue, instanceId: instance,
      generation: generation.uint64Value, sequence: sequence.uint64Value, type: type, requestId: request)
  }
}

/// Strict host-side contract reducer. Directional sequence counters are independent.
public struct FixtureControlSession: Sendable {
  public enum State: Sendable, Equatable { case awaitingHello, awaitingReady, ready, shutdownPending(String), terminal }
  public private(set) var state: State = .awaitingHello
  public private(set) var childSequence: UInt64 = 0
  public private(set) var hostSequence: UInt64 = 0
  public let instanceId: String
  public let generation: UInt64

  public init(instanceId: String, generation: UInt64) { self.instanceId = instanceId; self.generation = generation }

  public mutating func acceptChild(_ frame: FixtureControlFrame) throws {
    guard state != .terminal else { throw FixtureControlError.terminal }
    try validateIdentity(frame)
    guard frame.sequence == childSequence + 1 else { throw FixtureControlError.sequenceMismatch }
    switch (state, frame.type) {
    case (.awaitingHello, "hello"): childSequence = frame.sequence; state = .awaitingReady
    case (.awaitingReady, "ready"): childSequence = frame.sequence; state = .ready
    case let (.shutdownPending(request), "shutdown_complete"):
      guard frame.requestId == request else { throw FixtureControlError.requestMismatch }
      childSequence = frame.sequence; state = .terminal
    default: throw FixtureControlError.invalidOrder
    }
  }

  public mutating func makeShutdown(requestId: String) throws -> FixtureControlFrame {
    guard state == .ready else { throw FixtureControlError.invalidOrder }
    guard !requestId.isEmpty else { throw FixtureControlError.invalidField("requestId") }
    hostSequence += 1; state = .shutdownPending(requestId)
    return FixtureControlFrame(instanceId: instanceId, generation: generation, sequence: hostSequence, type: "shutdown", requestId: requestId)
  }

  private func validateIdentity(_ frame: FixtureControlFrame) throws {
    guard frame.schemaVersion == 1, frame.instanceId == instanceId, frame.generation == generation else { throw FixtureControlError.identityMismatch }
  }
}
