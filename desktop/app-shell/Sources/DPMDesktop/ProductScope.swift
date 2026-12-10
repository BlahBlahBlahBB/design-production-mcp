#if DPM_PRODUCT_BUILD
import Foundation
import CoreFoundation
import Darwin
import DPMRuntimeHostCore

struct ProductChildPipes {
  let input = Pipe()
  let output = Pipe()
  let errors = Pipe()

  init(_ child: Process) throws {
    guard fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1) != -1 else {
      throw RuntimeHostError.verificationFailed("The runtime control pipe could not be configured.")
    }
    child.standardInput = input
    child.standardOutput = output
    child.standardError = errors
  }
}

struct ProductControlFrame {
  let instanceId: String
  let generation: UInt64
  let sequence: UInt64
  let type: String
  let requestId: String?
  let payload: [String: Any]

  init(instanceId: String, generation: UInt64, sequence: UInt64, type: String,
       requestId: String? = nil, payload: [String: Any] = [:]) {
    self.instanceId = instanceId; self.generation = generation; self.sequence = sequence
    self.type = type; self.requestId = requestId; self.payload = payload
  }

  func encoded() throws -> Data {
    var object: [String: Any] = ["schemaVersion": 1, "instanceId": instanceId,
      "generation": generation, "sequence": sequence, "type": type, "payload": payload]
    if let requestId { object["requestId"] = requestId }
    let body = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    guard !body.isEmpty, body.count <= 16 * 1024 else { throw RuntimeHostError.verificationFailed("Product control frame is too large.") }
    var frame = body; frame.append(0x0a); return frame
  }

  static func decode(_ data: Data, instanceId: String, generation: UInt64) throws -> ProductControlFrame {
    guard data.count <= 16 * 1024,
          let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          Set(object.keys).isSubset(of: Set(["schemaVersion", "instanceId", "generation", "sequence", "type", "requestId", "payload"])),
          let schema = object["schemaVersion"] as? NSNumber, CFGetTypeID(schema) != CFBooleanGetTypeID(), schema.doubleValue == 1,
          let frameInstance = object["instanceId"] as? String, frameInstance == instanceId,
          let rawGeneration = object["generation"] as? NSNumber, CFGetTypeID(rawGeneration) != CFBooleanGetTypeID(), rawGeneration.doubleValue == Double(generation),
          let rawSequence = object["sequence"] as? NSNumber, CFGetTypeID(rawSequence) != CFBooleanGetTypeID(),
          rawSequence.doubleValue > 0, rawSequence.doubleValue <= 9_007_199_254_740_991, rawSequence.doubleValue.rounded(.towardZero) == rawSequence.doubleValue,
          let type = object["type"] as? String, !type.isEmpty,
          let payload = object["payload"] as? [String: Any] else {
      throw RuntimeHostError.verificationFailed("Product control frame failed validation.")
    }
    let requestId = object["requestId"] as? String
    if object["requestId"] != nil && (requestId == nil || requestId?.isEmpty == true || (requestId?.utf8.count ?? 0) > 128) {
      throw RuntimeHostError.verificationFailed("Product control request identifier is invalid.")
    }
    return ProductControlFrame(instanceId: frameInstance, generation: generation,
      sequence: rawSequence.uint64Value, type: type, requestId: requestId, payload: payload)
  }
}

#endif
