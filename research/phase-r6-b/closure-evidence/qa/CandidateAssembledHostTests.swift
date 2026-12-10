import Foundation
import Darwin
import Testing
@testable import DPMRuntimeHostCore

struct CandidateAssembledHostTests {
  @Test(.timeLimit(.minutes(1))) func assembledRuntimeUsesHostControlAndVerifiedChildPath() throws {
    let path = try #require(ProcessInfo.processInfo.environment["DPM_QA_CANDIDATE_APP"])
    let resources = URL(fileURLWithPath:path).appendingPathComponent("Contents/Resources")
    let root = resources.appendingPathComponent("DPMRuntime")
    let node = root.appendingPathComponent("node/bin/node")
    let launcher = resources.appendingPathComponent("DPMRuntimeHost_DPMRuntimeHostCore.bundle/ProductAdapter/product-http-launcher.mjs")
    let manifest = try #require(JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("runtime-manifest.json"))) as? [String:Any])
    let build = try #require(manifest["buildId"] as? String)
    let account=URL(fileURLWithPath:"/private/tmp").appendingPathComponent("r6b-host-candidate-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at:account.appendingPathComponent("Library/Application Support"),withIntermediateDirectories:true)
    let roots=try RuntimeStateRoots.prepareEnvironment(for:.qa,home:account)
    let instance=UUID().uuidString.lowercased(),port=try LoopbackPortSelector.selectAvailablePort()
    let child=Process(),input=Pipe(),output=Pipe(),errors=Pipe()
    child.executableURL=node;child.arguments=[launcher.path];child.standardInput=input;child.standardOutput=output;child.standardError=errors
    child.environment=roots.childEnvironment.merging(["PATH":"/usr/bin:/bin:/usr/sbin:/sbin","DPM_PRODUCT_INSTANCE_ID":instance,"DPM_PRODUCT_GENERATION":"1","DPM_RUNTIME_BUILD_ID":build,"DPM_RUNTIME_STATE_DOMAIN":"plan-b-qa","DPM_MCP_HTTP_PORT":String(port),"DPM_MCP_ACCESS_TOKEN":UUID().uuidString+UUID().uuidString]){_,v in v}
    try child.run()
    defer {if child.isRunning{child.terminate();child.waitUntilExit()}}
    func readFrame() throws -> [String:Any] {
      var bytes=Data()
      while bytes.count<16384 {
        let next=output.fileHandleForReading.readData(ofLength:1)
        if next.isEmpty {throw NSError(domain:"CandidateHostQA",code:1)}
        if next.first == 10 {return try #require(JSONSerialization.jsonObject(with:bytes) as? [String:Any])}
        bytes.append(next)
      }
      throw NSError(domain:"CandidateHostQA",code:2)
    }
    let hello=try readFrame();#expect(hello["type"] as? String == "hello")
    let identity=try RuntimeProcessIdentityVerifier.inspectChild(nodePID:child.processIdentifier,expectedParentPID:getpid(),expectedNode:node)
    #expect(identity.pid == child.processIdentifier)
    var command=try JSONSerialization.data(withJSONObject:["schemaVersion":1,"instanceId":instance,"generation":1,"sequence":1,"type":"start","payload":[:]] as [String:Any]);command.append(10)
    try input.fileHandleForWriting.write(contentsOf:command)
    let ready=try readFrame();#expect(ready["type"] as? String == "ready")
    #expect((ready["payload"] as? [String:Any])?["port"] as? Int == port)
    try input.fileHandleForWriting.close()
    child.waitUntilExit();#expect(child.terminationReason == .exit);#expect(child.terminationStatus == 0)
    print("CANDIDATE_HOST_ACTUAL_CHILD_IDENTITY_AND_DRAIN_PASS")
  }
}
