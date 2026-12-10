import Foundation
import CryptoKit

/// Explicit QA resource descriptions. No PATH or source-tree lookup is performed.
public struct FixtureQAResources: Sendable {
  public static let fixtureSHA256 = "f4b643c1a69cbcbc018fd61d339db5061de03492e0d7c536321a029ec6eaa8dc"
  public static let httpFixtureSHA256 = "642c80239a65b29dffb23fedbb0c089289d724de0ff92d19e533a1765bda64e6"
  private static var fixtureBundle: Bundle? {
    #if DPM_PRODUCT_BUILD && !DPM_SWIFTPM_TEST_RESOURCES
    // SwiftPM's generated accessor embeds an absolute build-directory fallback.
    return Bundle.main.resourceURL.flatMap {
      Bundle(url: $0.appendingPathComponent("DPMRuntimeHost_DPMRuntimeHostCore.bundle"))
    }
    #else
    return Bundle.module
    #endif
  }

  public static func bundledFixtureURL() throws -> URL {
    guard let url = fixtureBundle?.url(forResource: "control-protocol-fixture", withExtension: "mjs", subdirectory: "QAFixture") else { throw ValidationError.unavailable }
    return url
  }
  public static func bundledHTTPFixtureURL() throws -> URL {
    guard let url = fixtureBundle?.url(forResource: "streamable-http-fixture", withExtension: "mjs", subdirectory: "QAFixture") else { throw ValidationError.unavailable }
    return url
  }
  public let node: URL
  public let fixture: URL
  public let nodeSHA256: String
  public let fixtureSHA256: String

  public init(node: URL, fixture: URL, nodeSHA256: String, fixtureSHA256: String) {
    self.node = node
    self.fixture = fixture
    self.nodeSHA256 = nodeSHA256
    self.fixtureSHA256 = fixtureSHA256
  }

  public enum ValidationError: Error, Equatable {
    case unavailable
    case invalidDigest
    case digestMismatch
  }

  /// This validates bytes at the time of inspection; callers must also protect
  /// resources against replacement between validation and execution.
  public func validate() throws {
    try Self.validateFile(node, expected: nodeSHA256, executable: true)
    try Self.validateFile(fixture, expected: fixtureSHA256, executable: false)
  }

  private static func validateFile(_ url: URL, expected: String, executable: Bool) throws {
    guard expected.count == 64, expected.allSatisfy({ $0.isASCII && ($0.isNumber || ("a"..."f").contains($0)) }) else {
      throw ValidationError.invalidDigest
    }
    guard url.isFileURL, url.path.hasPrefix("/"), url.standardizedFileURL == url,
          url.resolvingSymlinksInPath() == url,
          (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
          (!executable || FileManager.default.isExecutableFile(atPath: url.path)),
          let data = try? Data(contentsOf: url, options: .mappedIfSafe) else {
      throw ValidationError.unavailable
    }
    let actual = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    guard actual == expected else { throw ValidationError.digestMismatch }
  }
}
