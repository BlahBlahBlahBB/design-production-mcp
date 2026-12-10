import Testing
@testable import DPMRuntimeHostCore
struct DPMRuntimeHostCoreTests {
  @Test func tokenHasTheFrozenFortyEightByteURLSafeShape() throws { let token = try TokenGenerator.generate(); #expect(token.count == 64); #expect(!token.contains("+")); #expect(!token.contains("/")); #expect(!token.contains("=")) }
  @Test func portSelectionReturnsAValidPort() throws { #expect((1...65_535).contains(try LoopbackPortSelector.selectAvailablePort())) }
}
