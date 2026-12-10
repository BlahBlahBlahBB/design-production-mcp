import Foundation
import Testing
@testable import DPMRuntimeHostCore

@Test func qaResourcesFailClosedWhenMissingOrDigestMalformed() {
  let missing = URL(fileURLWithPath: "/nonexistent-dpm-fixture-resource")
  let validDigest = String(repeating: "0", count: 64)
  let missingResources = FixtureQAResources(node: missing, fixture: missing, nodeSHA256: validDigest, fixtureSHA256: validDigest)
  #expect(throws: FixtureQAResources.ValidationError.unavailable) { try missingResources.validate() }
  let malformed = FixtureQAResources(node: missing, fixture: missing, nodeSHA256: "bad", fixtureSHA256: validDigest)
  #expect(throws: FixtureQAResources.ValidationError.invalidDigest) { try malformed.validate() }
}
