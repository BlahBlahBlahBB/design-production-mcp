import CryptoKit
import Darwin
import Foundation
import Security

public struct RuntimeProcessIdentityEvidence: Codable, Sendable, Equatable {
  public let runID: String
  public let buildID: String
  public let bundleIdentifier: String
  public let bundlePath: String
  public let runtimeDomain: String
  public let desktopPID: Int32
  public let desktopExecutablePath: String
  public let desktopExecutableSHA256: String
  public let desktopCodeDirectoryHash: String
  public let nodePID: Int32
  public let nodePPID: Int32
  public let nodeExecutablePath: String
  public let nodeExecutableSHA256: String
  public let runtimeRoot: String
  public let runtimeContentSHA256: String
  public let sourceFingerprint: String

  public var identityVerified: Bool { true }
}

public struct RuntimeChildProcessIdentity: Codable, Sendable, Equatable {
  public let pid: Int32
  public let ppid: Int32
  public let executablePath: String
  public let executableSHA256: String
}

public enum RuntimeProcessIdentityError: String, LocalizedError, Sendable {
  case desktopCode = "DESKTOP_CODE_IDENTITY_INVALID"
  case embeddedBuild = "EMBEDDED_BUILD_IDENTITY_INVALID"
  case manifestSeal = "BUILD_MANIFEST_SEAL_INVALID"
  case processPath = "PROCESS_PATH_MISMATCH"
  case processParent = "PROCESS_PARENT_MISMATCH"
  case nodeDigest = "NODE_EXECUTABLE_DIGEST_MISMATCH"
  case runtimeTree = "RUNTIME_TREE_IDENTITY_INVALID"
  case collection = "PROCESS_IDENTITY_UNAVAILABLE"

  public var errorDescription: String? { rawValue }
}

public enum RuntimeProcessIdentityVerifier {
  public static func capture(nodePID: Int32, runID: UUID, buildID: String,
      expectedNode: URL, runtimeRoot: URL, bundle: Bundle = .main) throws -> RuntimeProcessIdentityEvidence {
    guard UUID(uuidString: buildID) != nil else { throw RuntimeProcessIdentityError.embeddedBuild }
    let desktopPID = getpid()
    guard let observedPath = processPath(desktopPID) else { throw RuntimeProcessIdentityError.collection }
    let desktopURL = URL(fileURLWithPath: observedPath).standardizedFileURL
    guard desktopURL.path == bundle.executableURL?.standardizedFileURL.path else {
      throw RuntimeProcessIdentityError.processPath
    }
    guard let resourceRoot = bundle.resourceURL,
          runtimeRoot.standardizedFileURL.path == resourceRoot.appendingPathComponent("DPMRuntime").standardizedFileURL.path,
          expectedNode.standardizedFileURL.path == runtimeRoot.appendingPathComponent("node/bin/node").standardizedFileURL.path else {
      throw RuntimeProcessIdentityError.processPath
    }

    let (staticCode, cdHash, signingIdentifier) = try verifyRunningDesktop(bundleURL: bundle.bundleURL)
    let embeddedData = try sealedResource("Resources/BuildIdentity.json",
      at: resourceRoot.appendingPathComponent("BuildIdentity.json"), in: staticCode)
    let runtimeData = try sealedResource("Resources/DPMRuntime/runtime-manifest.json",
      at: runtimeRoot.appendingPathComponent("runtime-manifest.json"), in: staticCode)
    guard SecStaticCodeCheckValidity(staticCode,
        SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures), nil) == errSecSuccess else {
      throw RuntimeProcessIdentityError.desktopCode
    }

    guard let info = bundle.infoDictionary,
          let bundleID = info["CFBundleIdentifier"] as? String, bundleID == signingIdentifier,
          info["DPMBuildID"] as? String == buildID,
          let domain = info["DPMRuntimeDomain"] as? String,
          let source = info["DPMSourceIdentitySHA256"] as? String,
          let embedded = try? JSONSerialization.jsonObject(with: embeddedData) as? [String: Any],
          embedded["buildId"] as? String == buildID, embedded["sourceFingerprint"] as? String == source,
          embedded["runtimeDomain"] as? String == domain,
          let products = embedded["buildProducts"] as? [String: Any],
          products["bundleIdentifier"] as? String == bundleID,
          let manifest = try? JSONSerialization.jsonObject(with: runtimeData) as? [String: Any],
          manifest["buildId"] as? String == buildID, manifest["sourceIdentitySHA256"] as? String == source,
          manifest["runtimeDomain"] as? String == domain,
          let expectedRuntimeHash = manifest["runtimeContentSHA256"] as? String,
          let expectedNodeHash = manifest["nodeBinarySHA256"] as? String,
          products["runtimeContentSHA256"] as? String == expectedRuntimeHash,
          products["nodeExecutableSHA256"] as? String == expectedNodeHash else {
      throw RuntimeProcessIdentityError.embeddedBuild
    }

    let child = try inspectChild(nodePID: nodePID, expectedParentPID: desktopPID, expectedNode: expectedNode)
    guard child.executableSHA256 == expectedNodeHash else { throw RuntimeProcessIdentityError.nodeDigest }
    guard let runtimeHash = try? hashTree(runtimeRoot, excluding: ["runtime-manifest.json"]),
          runtimeHash == expectedRuntimeHash else { throw RuntimeProcessIdentityError.runtimeTree }
    guard let desktopBytes = try? Data(contentsOf: desktopURL) else { throw RuntimeProcessIdentityError.collection }
    return RuntimeProcessIdentityEvidence(runID: runID.uuidString.lowercased(), buildID: buildID,
      bundleIdentifier: bundleID, bundlePath: bundle.bundleURL.standardizedFileURL.path,
      runtimeDomain: domain, desktopPID: desktopPID, desktopExecutablePath: desktopURL.path,
      desktopExecutableSHA256: SHA256.hash(data: desktopBytes).hex, desktopCodeDirectoryHash: cdHash,
      nodePID: nodePID, nodePPID: child.ppid, nodeExecutablePath: child.executablePath,
      nodeExecutableSHA256: child.executableSHA256, runtimeRoot: runtimeRoot.standardizedFileURL.path,
      runtimeContentSHA256: runtimeHash, sourceFingerprint: source)
  }

  private static func verifyRunningDesktop(bundleURL: URL) throws -> (SecStaticCode, String, String) {
    let flags = SecCSFlags()
    var disk: SecStaticCode?
    var live: SecCode?
    var metadata: CFDictionary?
    guard SecCodeCopySelf(flags, &live) == errSecSuccess, let live,
          SecStaticCodeCreateWithPath(bundleURL as CFURL, flags, &disk) == errSecSuccess, let disk,
          SecCodeCopySigningInformation(disk, SecCSFlags(rawValue: kSecCSSigningInformation), &metadata) == errSecSuccess,
          let metadata = metadata as NSDictionary?,
          let digest = metadata[kSecCodeInfoUnique] as? Data, digest.count == 20,
          let identifier = metadata[kSecCodeInfoIdentifier] as? String else {
      throw RuntimeProcessIdentityError.desktopCode
    }
    let cdHash = digest.map { String(format: "%02x", $0) }.joined()
    var requirement: SecRequirement?
    let expression = "cdhash H\"\(cdHash)\"" as CFString
    // Bind the live process to this precise disk signature, within the current
    // architecture. Ad-hoc signing supplies integrity, not publisher trust.
    guard SecRequirementCreateWithString(expression, flags, &requirement) == errSecSuccess,
          let requirement,
          SecCodeCheckValidity(live, flags, requirement) == errSecSuccess else {
      throw RuntimeProcessIdentityError.desktopCode
    }
    return (disk, cdHash, identifier)
  }

  private static func sealedResource(_ relativePath: String, at url: URL, in code: SecStaticCode) throws -> Data {
    guard let data = try? Data(contentsOf: url),
          SecCodeValidateFileResource(code, relativePath as CFString, data as CFData, SecCSFlags()) == errSecSuccess else {
      throw RuntimeProcessIdentityError.manifestSeal
    }
    return data
  }

  public static func inspectChild(nodePID: Int32, expectedParentPID: Int32, expectedNode: URL) throws -> RuntimeChildProcessIdentity {
    guard nodePID > 0, expectedParentPID > 0,
          let path = processPath(nodePID), let ppid = parentProcessID(nodePID) else {
      throw RuntimeProcessIdentityError.collection
    }
    let nodeURL = URL(fileURLWithPath: path).standardizedFileURL
    guard ppid == expectedParentPID else { throw RuntimeProcessIdentityError.processParent }
    guard nodeURL.path == expectedNode.standardizedFileURL.path else { throw RuntimeProcessIdentityError.processPath }
    guard let bytes = try? Data(contentsOf: nodeURL) else { throw RuntimeProcessIdentityError.collection }
    return RuntimeChildProcessIdentity(pid: nodePID, ppid: ppid, executablePath: nodeURL.path,
      executableSHA256: SHA256.hash(data: bytes).hex)
  }

  private static func processPath(_ pid: Int32) -> String? {
    var bytes = [CChar](repeating: 0, count: Int(MAXPATHLEN))
    let length = bytes.withUnsafeMutableBytes { buffer in
      proc_pidpath(pid, buffer.baseAddress, UInt32(buffer.count))
    }
    guard length > 0 else { return nil }
    return String(decoding: bytes.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
  }

  private static func parentProcessID(_ pid: Int32) -> Int32? {
    var info = proc_bsdinfo()
    let length = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.stride))
    guard length == MemoryLayout<proc_bsdinfo>.stride else { return nil }
    return Int32(info.pbi_ppid)
  }

  private static func hashTree(_ root: URL, excluding excluded: Set<String>) throws -> String {
    let hasher = HashAccumulator()
    func visit(_ directory: URL) throws {
      let entries = try FileManager.default.contentsOfDirectory(at: directory,
        includingPropertiesForKeys: [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey],
        options: []).sorted { $0.lastPathComponent < $1.lastPathComponent }
      for entry in entries {
        let relative = String(entry.path.dropFirst(root.path.count + 1))
        if excluded.contains(relative) { continue }
        let values = try entry.resourceValues(forKeys: [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey])
        if values.isSymbolicLink == true {
          let target = try FileManager.default.destinationOfSymbolicLink(atPath: entry.path)
          hasher.update("L \(relative)\n\(target)\n")
        } else if values.isDirectory == true {
          hasher.update("D \(relative)\n")
          try visit(entry)
        } else if values.isRegularFile == true {
          let attributes = try FileManager.default.attributesOfItem(atPath: entry.path)
          let mode = attributes[.posixPermissions] as? Int ?? 0
          let data = try Data(contentsOf: entry, options: .mappedIfSafe)
          hasher.update("F \(relative) \(mode)\n")
          hasher.update(data)
        } else {
          throw RuntimeProcessIdentityError.runtimeTree
        }
      }
    }
    try visit(root)
    return hasher.finalize()
  }
}

private final class HashAccumulator {
  private var hasher = SHA256()
  func update(_ value: String) { hasher.update(data: Data(value.utf8)) }
  func update(_ value: Data) { hasher.update(data: value) }
  func finalize() -> String { hasher.finalize().hex }
}

private extension SHA256.Digest {
  var hex: String { map { String(format: "%02x", $0) }.joined() }
}
