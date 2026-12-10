// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "DPMDesktop",
  defaultLocalization: "zh-Hans",
  platforms: [.macOS(.v15)],
  dependencies: [
    .package(path: "../runtime-host"),
    .package(url: "https://github.com/sparkle-project/Sparkle.git", exact: "2.10.1"),
  ],
  targets: [
    .executableTarget(
      name: "DPMDesktop",
      dependencies: [
        .product(name: "DPMRuntimeHostCore", package: "runtime-host"),
        .product(name: "Sparkle", package: "Sparkle"),
      ],
      resources: [.process("Resources")]
    ),
    .testTarget(name: "DPMDesktopTests", dependencies: ["DPMDesktop"]),
  ]
)
