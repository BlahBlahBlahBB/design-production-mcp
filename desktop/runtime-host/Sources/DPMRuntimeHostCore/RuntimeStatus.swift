import Foundation
import CoreFoundation

/// States displayed by the offline desktop shell. No state in this model proves
/// that a production MCP service is running.
public enum RuntimeStatus: String, Codable, Sendable, CaseIterable {
  case notStarted = "RUNTIME_NOT_STARTED"
  case starting = "RUNTIME_STARTING"
  case controlReady = "CONTROL_READY"
  case unknown = "UNKNOWN"
  case unverified = "UNVERIFIED"
  case stale = "STALE"
  case failed = "RUNTIME_FAILED"
  case stopped = "RUNTIME_STOPPED"
}

public enum ShutdownEvidence: String, Codable, Sendable {
  case notProvided = "NOT_PROVIDED"
  case verifiedTerminal = "VERIFIED_TERMINAL"
}

public enum RuntimeProtocolError: Error, Equatable, Sendable {
  case invalidJSON
  case invalidFields
  case invalidSchemaVersion
  case invalidValue
  case oversizedMessage
  case instanceMismatch
  case sequenceNotIncreasing
}

/// Version 1 is deliberately small and exact-keyed. `simulated` is mandatory;
/// CONTROL_READY is accepted only as an explicitly simulated state.
public struct RuntimeStatusMessage: Codable, Equatable, Sendable {
  public static let currentSchemaVersion = 1
  public static let maximumEncodedBytes = 4_096
  public static let maximumInstanceIDLength = 128
  public static let maximumDetailLength = 512

  public let schemaVersion: Int
  public let instanceId: String
  public let sequence: UInt64
  public let status: RuntimeStatus
  public let simulated: Bool
  public let shutdownEvidence: ShutdownEvidence
  public let detail: String

  public init(instanceId: String, sequence: UInt64, status: RuntimeStatus,
              simulated: Bool, shutdownEvidence: ShutdownEvidence = .notProvided,
              detail: String = "") throws {
    guard Self.validIdentifier(instanceId), detail.utf8.count <= Self.maximumDetailLength,
          !detail.containsCredentialLikeValue else { throw RuntimeProtocolError.invalidValue }
    guard status != .controlReady || simulated else { throw RuntimeProtocolError.invalidValue }
    guard shutdownEvidence != .verifiedTerminal || status == .stopped else {
      throw RuntimeProtocolError.invalidValue
    }
    self.schemaVersion = Self.currentSchemaVersion
    self.instanceId = instanceId
    self.sequence = sequence
    self.status = status
    self.simulated = simulated
    self.shutdownEvidence = shutdownEvidence
    self.detail = detail
  }

  public static func decode(_ data: Data) throws -> RuntimeStatusMessage {
    guard data.count <= maximumEncodedBytes else { throw RuntimeProtocolError.oversizedMessage }
    let json: Any
    do { json = try JSONSerialization.jsonObject(with: data) }
    catch { throw RuntimeProtocolError.invalidJSON }
    guard let object = json as? [String: Any],
          Set(object.keys) == Set(["schemaVersion", "instanceId", "sequence", "status", "simulated", "shutdownEvidence", "detail"]),
          let schema = object["schemaVersion"] as? Int,
          let instanceId = object["instanceId"] as? String,
          let sequenceNumber = object["sequence"] as? NSNumber,
          CFGetTypeID(sequenceNumber) != CFBooleanGetTypeID(),
          sequenceNumber.int64Value >= 0,
          let sequence = UInt64(exactly: sequenceNumber.int64Value),
          let statusText = object["status"] as? String, let status = RuntimeStatus(rawValue: statusText),
          let simulated = object["simulated"] as? Bool,
          let proofText = object["shutdownEvidence"] as? String, let proof = ShutdownEvidence(rawValue: proofText),
          let detail = object["detail"] as? String else { throw RuntimeProtocolError.invalidFields }
    guard schema == currentSchemaVersion else { throw RuntimeProtocolError.invalidSchemaVersion }
    return try RuntimeStatusMessage(instanceId: instanceId, sequence: sequence, status: status,
                                    simulated: simulated, shutdownEvidence: proof, detail: detail)
  }

  public func encoded() throws -> Data {
    let data = try JSONEncoder().encode(self)
    guard data.count <= Self.maximumEncodedBytes else { throw RuntimeProtocolError.oversizedMessage }
    return data
  }

  private static func validIdentifier(_ value: String) -> Bool {
    !value.isEmpty && value.utf8.count <= maximumInstanceIDLength &&
      value.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_.")).contains($0) }
  }
}

public struct RuntimeStatusSnapshot: Equatable, Sendable {
  public let status: RuntimeStatus
  public let instanceId: String?
  public let sequence: UInt64?
  public let simulated: Bool
  public let shutdownEvidence: ShutdownEvidence
  public let detail: String

  public var displayLabel: String {
    if simulated && status == .controlReady { return "模拟 · CONTROL_READY（非真实服务就绪）" }
    if simulated { return "模拟 · \(status.rawValue)" }
    return status.rawValue
  }

  public static let initial = RuntimeStatusSnapshot(status: .notStarted, instanceId: nil,
    sequence: nil, simulated: true, shutdownEvidence: .notProvided, detail: "离线模拟；服务未启动。")
}

/// In-memory reducer only: it does not create a channel, launch a process, or
/// infer process termination from channel loss.
public struct RuntimeStatusReducer: Sendable {
  public private(set) var snapshot: RuntimeStatusSnapshot
  private let expectedInstanceId: String
  private var unknownLatched = false

  public init(expectedInstanceId: String, initial: RuntimeStatusSnapshot = .initial) throws {
    guard !expectedInstanceId.isEmpty,
          expectedInstanceId.utf8.count <= RuntimeStatusMessage.maximumInstanceIDLength else {
      throw RuntimeProtocolError.invalidValue
    }
    self.expectedInstanceId = expectedInstanceId
    self.snapshot = initial
  }

  public mutating func accept(_ data: Data) throws {
    let message = try RuntimeStatusMessage.decode(data)
    guard message.instanceId == expectedInstanceId else { throw RuntimeProtocolError.instanceMismatch }
    if let sequence = snapshot.sequence, message.sequence <= sequence {
      throw RuntimeProtocolError.sequenceNotIncreasing
    }
    // UNKNOWN is sticky for the lifetime of this reducer. No later nominal
    // message constitutes recovery proof.
    if message.status == .unknown { unknownLatched = true }
    let status = unknownLatched ? RuntimeStatus.unknown : message.status
    let proof = status == .unknown ? .notProvided : message.shutdownEvidence
    snapshot = RuntimeStatusSnapshot(status: status, instanceId: message.instanceId,
      sequence: message.sequence, simulated: message.simulated, shutdownEvidence: proof,
      detail: status == .unknown && message.status != .unknown ? "UNKNOWN 保持锁存；尚无恢复证明。" : message.detail)
  }

  public mutating func channelLost() {
    if unknownLatched { return }
    snapshot = RuntimeStatusSnapshot(status: .stale, instanceId: snapshot.instanceId,
      sequence: snapshot.sequence, simulated: true, shutdownEvidence: .notProvided,
      detail: "离线控制通道失联；运行状态已过期，关闭状态未验证。")
  }
}

public enum RuntimeStatusDiagnostics {
  /// Credential-free diagnostic export for the offline state model.
  public static func json(for snapshot: RuntimeStatusSnapshot) throws -> Data {
    let safeDetail = snapshot.detail.containsCredentialLikeValue ? "[REDACTED]" : snapshot.detail
    let object: [String: Any] = [
      "status": snapshot.status.rawValue,
      "simulated": snapshot.simulated,
      "shutdownEvidence": snapshot.shutdownEvidence.rawValue,
      "detail": safeDetail,
    ]
    return try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
  }
}

private extension String {
  var containsCredentialLikeValue: Bool {
    let lower = lowercased()
    return ["bearer ", "access_token", "access-token", "password=", "secret=", "api_key", "api-key"]
      .contains(where: lower.contains)
  }
}
