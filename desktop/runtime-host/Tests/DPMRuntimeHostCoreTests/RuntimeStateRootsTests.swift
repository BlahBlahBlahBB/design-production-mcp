import Foundation
import Testing
import Darwin
@testable import DPMRuntimeHostCore

struct RuntimeStateRootsTests {
  @Test func productAndQAUseDistinctExplicitStateRootComponents() {
    let home = URL(fileURLWithPath: "/fixture/home", isDirectory: true)
    #expect(RuntimeStateRoots.product(home: home).path == "/fixture/home/Library/Application Support/com.dpm.desktop.delivery02")
    #expect(RuntimeStateRoots.qa(home: home).path == "/fixture/home/Library/Application Support/com.dpm.desktop.p1a-qa01r2")
    #expect(RuntimeStateRoots.qaCandidate(home: home).path == "/fixture/home/Library/Application Support/com.dpm.desktop.p2c-qa-candidate")
    #expect(RuntimeStateRoots.r7ACandidate(home: home).path == "/fixture/home/Library/Application Support/com.dpm.desktop.r7a-p0-01-candidate")
    #expect(RuntimeStateRoots.productComponent != RuntimeStateRoots.qaComponent)
    #expect(RuntimeStateRoots.productComponent != RuntimeStateRoots.qaCandidateComponent)
    #expect(RuntimeStateRoots.productComponent != RuntimeStateRoots.r7ACandidateComponent)
  }

  @Test func qaAndProductPreparePrivateDisjointRuntimeHomesTempsAndCaches() throws {
    let fixture = FileManager.default.temporaryDirectory.appendingPathComponent("dpm-runtime-roots-\(UUID().uuidString)", isDirectory: true)
    let home = fixture.appendingPathComponent("account", isDirectory: true)
    try FileManager.default.createDirectory(at: home.appendingPathComponent("Library/Application Support", isDirectory: true),
      withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
    defer { try? FileManager.default.removeItem(at: fixture) }

    let qa = try RuntimeStateRoots.prepareEnvironment(for: .qa, home: home)
    let candidate = try RuntimeStateRoots.prepareEnvironment(for: .qaCandidate, home: home)
    let r7Candidate = try RuntimeStateRoots.prepareEnvironment(for: .r7ACandidate, home: home)
    let product = try RuntimeStateRoots.prepareEnvironment(for: .product, home: home)
    #expect(qa.stateRoot != product.stateRoot)
    #expect(candidate.stateRoot != qa.stateRoot)
    #expect(candidate.stateRoot != product.stateRoot)
    #expect(r7Candidate.stateRoot != product.stateRoot)
    #expect(r7Candidate.stateRoot != candidate.stateRoot)
    #expect(qa.home != product.home)
    #expect(qa.temporary != product.temporary)
    #expect(qa.cache != product.cache)
    #expect(candidate.home != product.home)
    #expect(candidate.temporary != product.temporary)
    #expect(candidate.cache != product.cache)
    for path in [qa.home, qa.temporary, qa.cache, candidate.home, candidate.temporary, candidate.cache,
                 r7Candidate.home, r7Candidate.temporary, r7Candidate.cache,
                 product.home, product.temporary, product.cache] {
      let attributes = try FileManager.default.attributesOfItem(atPath: path.path)
      #expect((attributes[.posixPermissions] as? NSNumber)?.intValue == 0o700)
    }
    #expect(qa.childEnvironment["HOME"] == qa.home.path)
    #expect(qa.childEnvironment["TMPDIR"] == qa.temporary.path)
    #expect(qa.childEnvironment["XDG_CACHE_HOME"] == qa.cache.path)
    #expect(candidate.childEnvironment["HOME"] == candidate.home.path)
    #expect(candidate.childEnvironment["TMPDIR"] == candidate.temporary.path)
    #expect(candidate.childEnvironment["XDG_CACHE_HOME"] == candidate.cache.path)
  }

  @Test func qaRuntimeRejectsSymlinkedApplicationSupportWithoutProductionFallback() throws {
    let fixture = FileManager.default.temporaryDirectory.appendingPathComponent("dpm-runtime-roots-link-\(UUID().uuidString)", isDirectory: true)
    let home = fixture.appendingPathComponent("account", isDirectory: true)
    let outside = fixture.appendingPathComponent("outside", isDirectory: true)
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
    try FileManager.default.createSymbolicLink(at: home.appendingPathComponent("Library", isDirectory: true), withDestinationURL: outside)
    defer { try? FileManager.default.removeItem(at: fixture) }
    #expect(throws: (any Error).self) { try RuntimeStateRoots.prepareEnvironment(for: .qa, home: home) }
    #expect(!FileManager.default.fileExists(atPath: outside.appendingPathComponent(RuntimeStateRoots.productComponent).path))
  }

  @Test func swiftHostNodeChildUsesScopedEnvironmentAndAuditsActualFileTargets() throws {
    let fixtureCandidate = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
      .appendingPathComponent("dpm-runtime-child-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: fixtureCandidate, withIntermediateDirectories: false)
    let fixture = fixtureCandidate.resolvingSymlinksInPath().standardizedFileURL
    let home = fixture.appendingPathComponent("account", isDirectory: true)
    try FileManager.default.createDirectory(at: home.appendingPathComponent("Library/Application Support", isDirectory: true),
      withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
    defer { try? FileManager.default.removeItem(at: fixture) }
    let roots = try RuntimeStateRoots.prepareEnvironment(for: .qa, home: home)
    let runID = UUID().uuidString.lowercased()
    let report = fixture.appendingPathComponent("child-report.json")
    let auditDirectory = fixture.appendingPathComponent("audit", isDirectory: true)
    let modulePath = try #require(ProcessInfo.processInfo.environment["DPM_TEST_RUNTIME_STATE_AUDIT_MODULE"])
    let pathValue = ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin"
    let node = pathValue.split(separator: ":").map { URL(fileURLWithPath: String($0)).appendingPathComponent("node") }
      .first { FileManager.default.isExecutableFile(atPath: $0.path) }
    let nodeURL = try #require(node)
    let source = #"""
      import os from 'node:os';
      import path from 'node:path';
      import { writeFile, mkdir, realpath } from 'node:fs/promises';
      import { pathToFileURL } from 'node:url';
      import { basename, dirname, join } from 'node:path';
      const { RuntimeStateAccessAudit } = await import(pathToFileURL(process.env.DPM_TEST_RUNTIME_STATE_AUDIT_MODULE).href);
      // Foundation and Node canonicalize /tmp differently on macOS. Resolve
      // this test-only fixture using the same Node filesystem API as the audit.
      const root = await realpath(process.env.DPM_RUNTIME_STATE_ROOT);
      const auditDirectory = join(await realpath(dirname(process.env.DPM_TEST_AUDIT_DIRECTORY)),
        basename(process.env.DPM_TEST_AUDIT_DIRECTORY));
      const runID = process.env.DPM_RUNTIME_RUN_ID;
      const audit = await RuntimeStateAccessAudit.create({ domain: 'qa', runID, stateRoot: root,
        auditDirectory });
      const observations = { home: os.homedir(), identityHome: os.userInfo().homedir, tmp: os.tmpdir(),
        tmpEnv: process.env.TMPDIR, tmpAlias: process.env.TMP, temp: process.env.TEMP,
        cache: process.env.XDG_CACHE_HOME, root, stateRootEnv: process.env.DPM_RUNTIME_STATE_ROOT };
      for (const relative of ['RuntimeEnvironment/tmp/probe.txt',
        'RuntimeEnvironment/cache/probe.txt', 'RuntimeEnvironment/Home/probe.txt']) {
        const target = path.join(root, relative);
        await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await audit.access('RuntimeEnvironmentProbe', target, 'create',
          () => writeFile(target, relative, { mode: 0o600, flag: 'wx' }));
      }
      await audit.close();
      await writeFile(process.env.DPM_TEST_REPORT, JSON.stringify(observations));
      """#
    let child = Process()
    child.executableURL = nodeURL
    child.arguments = ["--input-type=module", "-e", source]
    var environment = roots.childEnvironment
    environment["DPM_RUNTIME_STATE_ROOT"] = roots.stateRoot.path
    environment["DPM_RUNTIME_RUN_ID"] = runID
    environment["DPM_TEST_RUNTIME_STATE_AUDIT_MODULE"] = modulePath
    environment["DPM_TEST_AUDIT_DIRECTORY"] = auditDirectory.path
    environment["DPM_TEST_REPORT"] = report.path
    child.environment = environment
    let stdout = Pipe(), stderr = Pipe()
    child.standardOutput = stdout; child.standardError = stderr
    try child.run()
    child.waitUntilExit()
    let errorText = String(data: stderr.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    try #require(child.terminationStatus == 0, "Node child failed for root \(roots.stateRoot.path): \(errorText)")
    let observations = try JSONSerialization.jsonObject(with: Data(contentsOf: report)) as? [String: String]
    #expect(observations?["home"] == roots.home.path)
    #expect(observations?["tmp"] == roots.temporary.path)
    #expect(observations?["tmpEnv"] == roots.temporary.path)
    #expect(observations?["tmpAlias"] == roots.temporary.path)
    #expect(observations?["temp"] == roots.temporary.path)
    #expect(observations?["cache"] == roots.cache.path)
    #expect(observations?["stateRootEnv"] == roots.stateRoot.path)
    #expect(observations?["identityHome"] == FileManager.default.homeDirectoryForCurrentUser.path)

    let auditURL = auditDirectory.appendingPathComponent("\(runID).jsonl").resolvingSymlinksInPath()
    let rows = try String(contentsOf: auditURL, encoding: .utf8).split(separator: "\n").compactMap {
      try JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
    }
    let writes = rows.filter { $0["component"] as? String == "RuntimeEnvironmentProbe" && $0["event"] as? String == "begin" }
    #expect(writes.count == 3)
    #expect(Set(writes.compactMap { ($0["target"] as? [String: Any])?["relativePath"] as? String }) ==
      Set(["RuntimeEnvironment/tmp/probe.txt", "RuntimeEnvironment/cache/probe.txt", "RuntimeEnvironment/Home/probe.txt"]))
    for relative in ["RuntimeEnvironment/tmp/probe.txt", "RuntimeEnvironment/cache/probe.txt", "RuntimeEnvironment/Home/probe.txt"] {
      #expect(FileManager.default.fileExists(atPath: roots.stateRoot.appendingPathComponent(relative).path))
    }
  }
}
