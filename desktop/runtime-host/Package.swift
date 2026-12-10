// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "DPMRuntimeHost",
  platforms: [.macOS(.v13)],
  products: [
    .library(name: "DPMRuntimeHostCore", targets: ["DPMRuntimeHostCore"]),
    .executable(name: "dpm-runtime-host", targets: ["DPMRuntimeHost"]),
  ],
  targets: [
    .target(name: "DPMRuntimeHostCore", resources: [.copy("Resources/QAFixture"), .copy("Resources/HTTPAdapter"), .copy("Resources/ProductAdapter")]),
    .testTarget(name: "DPMRuntimeHostCoreTests", dependencies: ["DPMRuntimeHostCore"]),
    .executableTarget(name: "DPMRuntimeHost", dependencies: ["DPMRuntimeHostCore"]),
  ]
)
