import Darwin
import Foundation
import Synchronization
import Testing
@testable import DPMDesktop

struct LocalMCPCredentialStoreTests {
  private func withState(_ body: (URL) throws -> Void) throws {
    let root = URL(filePath: "/private/tmp", directoryHint: .isDirectory)
      .appendingPathComponent("dpm-credential-test-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false,
      attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: root) }
    try body(root)
  }

  @Test func freshStateCreatesOnePrivateCredentialAcrossConcurrentInitializers() throws {
    try withState { root in
      let results = Mutex([String]())
      let store = LocalMCPCredentialStore()
      DispatchQueue.concurrentPerform(iterations: 16) { _ in
        if let credential = try? store.loadOrCreate(in: root, stateRootCreated: true), !credential.clientsMustReconnect {
          results.withLock { $0.append(credential.token) }
        }
      }
      let stable = results.withLock { $0.count == 16 && Set($0).count == 1 }
      #expect(stable)
      let directory = root.appendingPathComponent("credentials")
      let file = directory.appendingPathComponent("mcp-access-token")
      var directoryInfo = stat()
      var fileInfo = stat()
      #expect(lstat(directory.path, &directoryInfo) == 0)
      #expect(lstat(file.path, &fileInfo) == 0)
      #expect(directoryInfo.st_mode & 0o7777 == 0o700)
      #expect(fileInfo.st_mode & 0o7777 == 0o600)
      #expect(directoryInfo.st_uid == geteuid() && fileInfo.st_uid == geteuid())
      #expect(fileInfo.st_size == 64)
    }
  }

  @Test func existingCredentialIsReusedWithoutReconfiguration() throws {
    try withState { root in
      let old = String(repeating: "a", count: 64)
      let directory = root.appendingPathComponent("credentials")
      let file = directory.appendingPathComponent("mcp-access-token")
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
        attributes: [.posixPermissions: 0o700])
      #expect(FileManager.default.createFile(atPath: file.path, contents: Data(old.utf8),
        attributes: [.posixPermissions: 0o600]))
      let credential = try LocalMCPCredentialStore().loadOrCreate(in: root, stateRootCreated: false)
      let reused = credential.token == old
      #expect(reused && !credential.clientsMustReconnect)
      #expect(try Data(contentsOf: file) == Data(old.utf8))
    }
  }

  @Test func missingCredentialInExistingStateRequestsReconfiguration() throws {
    try withState { root in
      let store = LocalMCPCredentialStore()
      let initial = try store.loadOrCreate(in: root, stateRootCreated: false)
      #expect(initial.clientsMustReconnect)
      let later = try store.loadOrCreate(in: root, stateRootCreated: false)
      let stable = initial.token == later.token
      #expect(stable && !later.clientsMustReconnect)
    }
  }

  @Test func unsafeEntriesFailClosedWithoutRewritingCredential() throws {
    try withState { root in
      let store = LocalMCPCredentialStore()
      _ = try store.loadOrCreate(in: root, stateRootCreated: false)
      let directory = root.appendingPathComponent("credentials")
      let file = directory.appendingPathComponent("mcp-access-token")
      #expect(chmod(directory.path, 0o755) == 0)
      #expect(throws: LocalMCPCredentialStore.Failure.unsafeDirectory) { try store.loadOrCreate(in: root, stateRootCreated: false) }
      #expect(chmod(directory.path, 0o700) == 0)
      #expect(chmod(file.path, 0o644) == 0)
      #expect(throws: LocalMCPCredentialStore.Failure.unsafeFile) { try store.loadOrCreate(in: root, stateRootCreated: false) }
      #expect(chmod(file.path, 0o600) == 0)

      let moved = directory.appendingPathComponent("original")
      try FileManager.default.moveItem(at: file, to: moved)
      try FileManager.default.createSymbolicLink(at: file, withDestinationURL: moved)
      #expect(throws: LocalMCPCredentialStore.Failure.unsafeFile) { try store.loadOrCreate(in: root, stateRootCreated: false) }
      try FileManager.default.removeItem(at: file)
      #expect(mkfifo(file.path, 0o600) == 0)
      #expect(throws: LocalMCPCredentialStore.Failure.unsafeFile) { try store.loadOrCreate(in: root, stateRootCreated: false) }
      try FileManager.default.removeItem(at: file)
      let invalid = Data("not-a-token".utf8)
      #expect(FileManager.default.createFile(atPath: file.path, contents: invalid, attributes: [.posixPermissions: 0o600]))
      #expect(throws: LocalMCPCredentialStore.Failure.invalidToken) { try store.loadOrCreate(in: root, stateRootCreated: false) }
      #expect(try Data(contentsOf: file) == invalid)
    }
  }

  @Test func rejectsDirectorySymlinkAndStateRootOwnedByAnotherUser() throws {
    try withState { root in
      let store = LocalMCPCredentialStore()
      try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("credentials"), withDestinationURL: root)
      #expect(throws: LocalMCPCredentialStore.Failure.unsafeDirectory) { try store.loadOrCreate(in: root, stateRootCreated: false) }
      var ancestor = stat()
      guard lstat("/private/tmp", &ancestor) == 0, ancestor.st_uid != geteuid() else { return }
      #expect(throws: LocalMCPCredentialStore.Failure.unsafeDirectory) {
        try store.loadOrCreate(in: URL(filePath: "/private/tmp"), stateRootCreated: false)
      }
    }
  }
}
