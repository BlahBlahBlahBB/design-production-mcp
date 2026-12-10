import Darwin
import Foundation

let args = CommandLine.arguments
let buildID = args[2]
let runID = UUID()
let runtime = Bundle.main.resourceURL!.appendingPathComponent("DPMRuntime")
let node = runtime.appendingPathComponent("node/bin/node")
let child = Process()
let output = Pipe()
child.executableURL = args[1] == "path" ? node.deletingLastPathComponent().appendingPathComponent("path-probe") : node
child.arguments = ["-e", "process.stdout.write('READY\\n'); setInterval(() => {}, 1000)"]
child.standardOutput = output
child.standardError = FileHandle.nullDevice

func runProbe() throws {
  try child.run()
  defer {
    if child.isRunning { child.terminate() }
    child.waitUntilExit()
  }
  guard String(decoding: output.fileHandleForReading.availableData, as: UTF8.self) == "READY\n" else {
    throw RuntimeProcessIdentityError.collection
  }
  if args[1] == "replace" {
    print("SWAP_READY")
    fflush(nil)
    guard readLine() == "continue" else { throw RuntimeProcessIdentityError.collection }
  }

  // Consult identity before publishing the test's inert readiness marker.
  let pid = args[1] == "unavailable" ? -1 : args[1] == "parent" ? getppid() : child.processIdentifier
  let identity = try RuntimeProcessIdentityVerifier.capture(nodePID: pid, runID: runID,
    buildID: buildID, expectedNode: node, runtimeRoot: runtime)
  guard identity.runID == runID.uuidString.lowercased(), identity.desktopPID == getpid(),
        identity.nodePID == child.processIdentifier, identity.nodePPID == getpid(),
        identity.nodeExecutablePath == node.standardizedFileURL.path, identity.identityVerified else {
    print("INCONSISTENT_FIXTURE_EVIDENCE")
    throw RuntimeProcessIdentityError.collection
  }
  print(String(decoding: try JSONEncoder().encode(identity), as: UTF8.self))
}

do {
  try runProbe()
} catch let error as RuntimeProcessIdentityError {
  print(error.rawValue)
  exit(20)
} catch {
  print("UNEXPECTED_TEST_FAILURE")
  exit(21)
}
