#if DPM_PRODUCT_BUILD
import Foundation
import Testing
@testable import DPMDesktop

struct ProductScopeStartTests {
  @Test func serviceStartControlCarriesNoBusinessScope() throws {
    let frame = ProductControlFrame(instanceId: "fixture-instance", generation: 7,
      sequence: 1, type: "start", payload: [:])
    let encoded = try frame.encoded()
    let line = Data(encoded.dropLast())
    let decoded = try ProductControlFrame.decode(line, instanceId: "fixture-instance", generation: 7)
    #expect(decoded.type == "start")
    #expect(decoded.payload.isEmpty)
    #expect(decoded.sequence == 1)
  }

  @Test func productControlRejectsWrongGenerationAndUnknownEnvelopeFields() throws {
    let frame = ProductControlFrame(instanceId: "fixture-instance", generation: 7,
      sequence: 1, type: "start", payload: [:])
    let encoded = try frame.encoded()
    #expect(throws: (any Error).self) {
      try ProductControlFrame.decode(Data(encoded.dropLast()), instanceId: "fixture-instance", generation: 8)
    }
    var object = try #require(JSONSerialization.jsonObject(with: Data(encoded.dropLast())) as? [String: Any])
    object["scope"] = ["masterPath": "/untrusted/MASTER.ai"]
    let tampered = try JSONSerialization.data(withJSONObject: object)
    #expect(throws: (any Error).self) {
      try ProductControlFrame.decode(tampered, instanceId: "fixture-instance", generation: 7)
    }
  }
}
#endif
