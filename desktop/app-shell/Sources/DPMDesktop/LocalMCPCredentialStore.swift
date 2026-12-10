import Darwin
import DPMRuntimeHostCore
import Foundation

struct LocalMCPCredentialStore: Sendable {
  enum Failure: String, Error {
    case unsafeDirectory = "localCredentialDirectoryUnsafe"
    case unsafeFile = "localCredentialFileUnsafe"
    case invalidToken = "localCredentialInvalid"
    case io = "localCredentialIO"
  }

  struct Credential: Sendable {
    let token: String
    let clientsMustReconnect: Bool
  }

  private static let directoryFlags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
  private static let filename = "mcp-access-token"

  func loadOrCreate(in stateRoot: URL, stateRootCreated: Bool) throws -> Credential {
    let root = try Self.openStateRoot(stateRoot)
    defer { close(root) }
    if mkdirat(root, "credentials", 0o700) == 0 {
      guard fsync(root) == 0 else { throw Failure.io }
    } else if errno != EEXIST {
      throw Failure.io
    }
    let directory = openat(root, "credentials", Self.directoryFlags)
    guard directory >= 0 else { throw Failure.unsafeDirectory }
    defer { close(directory) }
    try Self.validate(directory, type: S_IFDIR, mode: 0o700, failure: .unsafeDirectory)

    // The directory lock covers the lookup as well as publishing the token.
    while flock(directory, LOCK_EX) != 0 {
      guard errno == EINTR else { throw Failure.io }
    }
    if let token = try Self.readToken(in: directory) {
      return Credential(token: token, clientsMustReconnect: false)
    }

    let token = try Self.generate()
    try Self.publish(token, in: directory)
    return Credential(token: token, clientsMustReconnect: !stateRootCreated)
  }

  private static func openStateRoot(_ url: URL) throws -> Int32 {
    guard url.isFileURL, url.path.hasPrefix("/"), url.path != "/" else { throw Failure.unsafeDirectory }
    // Walk from an open ancestor so no path component can redirect the lookup via a symlink.
    let components = url.path.split(separator: "/")
    var current = Darwin.open("/", directoryFlags)
    guard current >= 0 else { throw Failure.unsafeDirectory }
    defer { if current >= 0 { close(current) } }
    for component in components {
      guard component != ".", component != ".." else { throw Failure.unsafeDirectory }
      let next = openat(current, String(component), directoryFlags)
      guard next >= 0 else { throw Failure.unsafeDirectory }
      close(current)
      current = next
      var status = stat()
      guard fstat(current, &status) == 0,
            status.st_uid == geteuid() || status.st_uid == 0,
            (status.st_mode & 0o022) == 0 || (status.st_uid == 0 && (status.st_mode & S_ISVTX) != 0)
      else { throw Failure.unsafeDirectory }
    }
    try validate(current, type: S_IFDIR, mode: 0o700, failure: .unsafeDirectory)
    let result = current
    current = -1
    return result
  }

  private static func validate(_ fd: Int32, type: mode_t, mode: mode_t, failure: Failure) throws {
    var status = stat()
    guard fstat(fd, &status) == 0, status.st_uid == geteuid(),
          status.st_mode & S_IFMT == type, status.st_mode & 0o7777 == mode,
          type != S_IFREG || status.st_nlink == 1 else { throw failure }
    guard let acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED) else {
      guard errno == ENOENT else { throw failure }
      return
    }
    defer { acl_free(UnsafeMutableRawPointer(acl)) }
    var entry: acl_entry_t?
    guard acl_get_entry(acl, ACL_FIRST_ENTRY.rawValue, &entry) == -1 && errno == EINVAL else { throw failure }
  }

  private static func readToken(in directory: Int32) throws -> String? {
    let fd = openat(directory, filename, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
    if fd < 0 && errno == ENOENT { return nil }
    guard fd >= 0 else { throw Failure.unsafeFile }
    defer { close(fd) }
    try validate(fd, type: S_IFREG, mode: 0o600, failure: .unsafeFile)
    let data: Data?
    do { data = try FileHandle(fileDescriptor: fd, closeOnDealloc: false).read(upToCount: 65) }
    catch { throw Failure.io }
    guard let data, let token = String(data: data, encoding: .utf8), isValid(token) else {
      throw Failure.invalidToken
    }
    return token
  }

  private static func publish(_ token: String, in directory: Int32) throws {
    let temporary = ".token-" + UUID().uuidString
    let fd = openat(directory, temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard fd >= 0 else { throw Failure.io }
    defer {
      close(fd)
      _ = unlinkat(directory, temporary, 0)
    }
    try validate(fd, type: S_IFREG, mode: 0o600, failure: .unsafeFile)
    do { try FileHandle(fileDescriptor: fd, closeOnDealloc: false).write(contentsOf: Data(token.utf8)) }
    catch { throw Failure.io }
    guard fsync(fd) == 0,
          renameatx_np(directory, temporary, directory, filename, UInt32(RENAME_EXCL)) == 0,
          fsync(directory) == 0 else { throw Failure.io }
  }

  private static func generate() throws -> String {
    do { return try TokenGenerator.generate() }
    catch { throw Failure.io }
  }

  private static func isValid(_ value: String) -> Bool {
    value.utf8.count == 64 && value.utf8.allSatisfy {
      (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95
    }
  }
}
