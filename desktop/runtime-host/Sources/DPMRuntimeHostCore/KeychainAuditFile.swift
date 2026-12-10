#if !DPM_PRODUCT_BUILD
import Darwin
import Foundation

struct KeychainAuditEvent: Encodable, Equatable {
  enum Operation: String, Codable { case read, insert }
  enum Phase: String, Codable { case begin, complete }
  struct Target: Codable, Equatable {
    let service: String
    let account: String
  }

  let runID: UUID
  let operationID: UUID
  let pid: Int32
  let operation: Operation
  let target: Target
  let event: Phase
  let osStatus: Int32?

  enum CodingKeys: String, CodingKey {
    case version, runID, operationID, pid, operation, target, event, osStatus
  }

  func encode(to encoder: any Encoder) throws {
    var fields = encoder.container(keyedBy: CodingKeys.self)
    try fields.encode(1, forKey: .version)
    try fields.encode(runID.uuidString.lowercased(), forKey: .runID)
    try fields.encode(operationID.uuidString.lowercased(), forKey: .operationID)
    try fields.encode(pid, forKey: .pid)
    try fields.encode(operation, forKey: .operation)
    try fields.encode(target, forKey: .target)
    try fields.encode(event, forKey: .event)
    try fields.encodeIfPresent(osStatus, forKey: .osStatus)
  }
}

/// A dedicated stream is required here because the existing diagnostics log is
/// best effort and can truncate. No query dictionary reaches this writer.
final class KeychainAuditFile: @unchecked Sendable {
  enum Failure: Error { case unavailable }
  private let descriptor: Int32
  private let lock = NSLock()
  private var failed = false

  convenience init(namespace: HTTPTokenNamespace, runID: UUID) throws {
    let directory = try Self.openDomainDirectory(home: Self.accountHome(), namespace: namespace)
    defer { close(directory) }
    try self.init(directory: directory, runID: runID)
  }

  init(directory: Int32, runID: UUID) throws {
    let name = runID.uuidString.lowercased() + ".jsonl"
    let file = openat(directory, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard file >= 0 else { throw Failure.unavailable }
    guard fsync(directory) == 0 else {
      close(file)
      throw Failure.unavailable
    }
    descriptor = file
  }

  deinit { close(descriptor) }

  func append(_ event: KeychainAuditEvent) throws {
    lock.lock()
    defer { lock.unlock() }
    guard !failed else { throw Failure.unavailable }

    let priorEnd = lseek(descriptor, 0, SEEK_CUR)
    guard priorEnd >= 0 else {
      failed = true
      throw Failure.unavailable
    }
    var bytes = try JSONEncoder().encode(event)
    bytes.append(0x0a)
    let synced = bytes.withUnsafeBytes { buffer in
      write(descriptor, buffer.baseAddress!, buffer.count) == buffer.count && fsync(descriptor) == 0
    }
    guard synced else {
      failed = true
      // Preserve the last known synchronized prefix when possible. If the
      // storage error also defeats rollback, the caller still reports failure.
      if ftruncate(descriptor, priorEnd) == 0 { _ = fsync(descriptor) }
      throw Failure.unavailable
    }
  }

  private static func accountHome() throws -> String {
    var entry = passwd()
    var result: UnsafeMutablePointer<passwd>?
    var buffer = [CChar](repeating: 0, count: 16_384)
    return try buffer.withUnsafeMutableBufferPointer { bytes in
      guard getpwuid_r(geteuid(), &entry, bytes.baseAddress, bytes.count, &result) == 0,
            result != nil, let path = entry.pw_dir, let home = String(validatingCString: path) else {
        throw Failure.unavailable
      }
      return home
    }
  }

  static func openDomainDirectory(home: String, namespace: HTTPTokenNamespace) throws -> Int32 {
    let components = home.split(separator: "/", omittingEmptySubsequences: false).dropFirst()
    guard home.hasPrefix("/"), !components.isEmpty,
          components.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && !$0.contains("\0") }) else {
      throw Failure.unavailable
    }
    let flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
    var directory = Darwin.open("/", flags)
    guard directory >= 0 else { throw Failure.unavailable }
    defer { if directory >= 0 { close(directory) } }

    func descend(_ name: String, ownerRequired: Bool, privateMode: Bool = false, create: Bool = false) throws {
      var next = openat(directory, name, flags)
      if next < 0 && errno == ENOENT && create {
        if mkdirat(directory, name, 0o700) != 0 && errno != EEXIST { throw Failure.unavailable }
        guard fsync(directory) == 0 else { throw Failure.unavailable }
        next = openat(directory, name, flags)
      }
      guard next >= 0 else { throw Failure.unavailable }
      var status = stat()
      let uid = geteuid()
      let mask: mode_t = privateMode ? 0o077 : 0o022
      // Root-owned sticky ancestors (e.g. /private/tmp) cannot have another
      // user's owned directory replaced by an unprivileged user.
      guard fstat(next, &status) == 0,
            status.st_uid == uid || (!ownerRequired && status.st_uid == 0),
            (status.st_mode & mask) == 0 ||
              (!ownerRequired && status.st_uid == 0 && (status.st_mode & 0o1000) != 0) else {
        close(next)
        throw Failure.unavailable
      }
      close(directory)
      directory = next
    }

    for (index, component) in components.enumerated() {
      try descend(String(component), ownerRequired: index == components.count - 1)
    }
    try descend("Library", ownerRequired: true)
    try descend("Logs", ownerRequired: true, create: true)
    try descend(namespace.service + ".keychain-audit", ownerRequired: true, privateMode: true, create: true)
    let result = directory
    directory = -1
    return result
  }

}
#endif
