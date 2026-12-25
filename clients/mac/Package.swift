// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ctxfile",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(name: "Workspace"),
        .testTarget(name: "WorkspaceTests", dependencies: ["Workspace"])
    ]
)
