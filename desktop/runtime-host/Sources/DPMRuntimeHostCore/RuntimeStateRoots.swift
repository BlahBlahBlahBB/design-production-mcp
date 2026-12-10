import Foundation
import Darwin

public enum RuntimeStateDomain: Sendable {
  case product
  case qa
  case qaCandidate
  case qaD0
  case planBQA
  case r7ACandidate
}

public struct RuntimeEnvironmentRoots: Sendable, Equatable {
  public let stateRoot: URL
  public let stateRootCreated: Bool
  public let home: URL
  public let temporary: URL
  public let cache: URL

  public var childEnvironment: [String: String] {
    ["HOME": home.path, "TMPDIR": temporary.path, "TMP": temporary.path, "TEMP": temporary.path,
      "XDG_CACHE_HOME": cache.path]
  }
}

public enum RuntimeStateRoots {
  public static let productComponent = "com.dpm.desktop.delivery02"
  public static let qaComponent = "com.dpm.desktop.p1a-qa01r2"
  public static let qaD0Component = "com.dpm.desktop.p2d0-qa-candidate"
  public static let qaCandidateComponent = "com.dpm.desktop.p2c-qa-candidate"
  public static let r7ACandidateComponent = "com.dpm.desktop.r7a-p0-01-candidate"

  public static func product(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
    home.appendingPathComponent("Library/Application Support", isDirectory: true)
      .appendingPathComponent(productComponent, isDirectory: true).standardizedFileURL
  }

  public static func qa(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
    home.appendingPathComponent("Library/Application Support", isDirectory: true)
      .appendingPathComponent(qaComponent, isDirectory: true).standardizedFileURL
  }

  public static func qaCandidate(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
    home.appendingPathComponent("Library/Application Support", isDirectory: true)
      .appendingPathComponent(qaCandidateComponent, isDirectory: true).standardizedFileURL
  }

  public static func r7ACandidate(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
    home.appendingPathComponent("Library/Application Support", isDirectory: true)
      .appendingPathComponent(r7ACandidateComponent, isDirectory: true).standardizedFileURL
  }

  /// Prepares domain-specific child-process HOME/tmp/cache roots. This only
  /// changes the launched Runtime environment; it never changes the Desktop
  /// process or the OS account home used for identity checks.
  public static func prepareEnvironment(for domain: RuntimeStateDomain,
      home: URL = FileManager.default.homeDirectoryForCurrentUser) throws -> RuntimeEnvironmentRoots {
    let accountHome = home.standardizedFileURL
    let selectedRoot: URL
    switch domain {
    case .product: selectedRoot = product(home: accountHome)
    case .qa: selectedRoot = qa(home: accountHome)
    case .qaCandidate: selectedRoot = qaCandidate(home: accountHome)
    case .r7ACandidate: selectedRoot = r7ACandidate(home: accountHome)
    case .planBQA: selectedRoot = accountHome.appendingPathComponent("Library/Application Support", isDirectory: true)
        .appendingPathComponent("com.dpm.desktop.plan-b-qa", isDirectory: true)
    case .qaD0: selectedRoot = accountHome.appendingPathComponent("Library/Application Support", isDirectory: true)
        .appendingPathComponent(qaD0Component, isDirectory: true)
    }
    let root = selectedRoot.standardizedFileURL
    try validateNoSymlinkPath(root, anchoredAt: accountHome)
    let stateRootCreated = try ensurePrivateDirectory(root)

    let environmentRoot = root.appendingPathComponent("RuntimeEnvironment", isDirectory: true)
    try ensurePrivateDirectory(environmentRoot)
    let roots = RuntimeEnvironmentRoots(
      stateRoot: root, stateRootCreated: stateRootCreated,
      home: environmentRoot.appendingPathComponent("Home", isDirectory: true),
      temporary: environmentRoot.appendingPathComponent("tmp", isDirectory: true),
      cache: environmentRoot.appendingPathComponent("cache", isDirectory: true))
    for directory in [roots.home, roots.temporary, roots.cache] {
      try validateNoSymlinkPath(directory, anchoredAt: accountHome)
      try ensurePrivateDirectory(directory)
    }
    return roots
  }

  private static func validateNoSymlinkPath(_ target: URL, anchoredAt home: URL) throws {
    let homePath = home.standardizedFileURL.path
    let targetPath = target.standardizedFileURL.path
    guard targetPath == homePath || targetPath.hasPrefix(homePath + "/") else {
      throw CocoaError(.fileReadNoPermission, userInfo: [NSLocalizedDescriptionKey: "Runtime state path escaped the account home."])
    }
    var current = home.standardizedFileURL
    let remainder = String(targetPath.dropFirst(homePath.count)).split(separator: "/")
    for component in remainder {
      current.appendPathComponent(String(component), isDirectory: true)
      var isDirectory: ObjCBool = false
      if FileManager.default.fileExists(atPath: current.path, isDirectory: &isDirectory) {
        let values = try current.resourceValues(forKeys: [.isSymbolicLinkKey])
        guard isDirectory.boolValue, values.isSymbolicLink != true,
              current.resolvingSymlinksInPath().standardizedFileURL.path == current.standardizedFileURL.path else {
          throw CocoaError(.fileReadNoPermission, userInfo: [NSLocalizedDescriptionKey: "Runtime state path contains an alias or non-directory component."])
        }
      }
    }
  }

  @discardableResult
  private static func ensurePrivateDirectory(_ directory: URL) throws -> Bool {
    var isDirectory: ObjCBool = false
    if FileManager.default.fileExists(atPath: directory.path, isDirectory: &isDirectory) {
      let attributes = try FileManager.default.attributesOfItem(atPath: directory.path)
      guard isDirectory.boolValue,
            (attributes[.ownerAccountID] as? NSNumber)?.intValue == Int(geteuid()),
            (attributes[.posixPermissions] as? NSNumber)?.intValue == 0o700 else {
        throw CocoaError(.fileReadNoPermission, userInfo: [NSLocalizedDescriptionKey: "Runtime state directory is not private and owner-controlled."])
      }
      return false
    }
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
      attributes: [.posixPermissions: 0o700])
    let attributes = try FileManager.default.attributesOfItem(atPath: directory.path)
    guard (attributes[.ownerAccountID] as? NSNumber)?.intValue == Int(geteuid()),
          (attributes[.posixPermissions] as? NSNumber)?.intValue == 0o700 else {
      throw CocoaError(.fileReadNoPermission, userInfo: [NSLocalizedDescriptionKey: "Runtime state directory creation was not private."])
    }
    return true
  }
}
