// swift-tools-version:5.10
// The swift-tools-version declares the minimum version of Swift required
// to build this package. The pinned toolchain version for reproducible
// builds is in .swift-version.

import PackageDescription

let package = Package(
    name: "EloquentPool",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .executable(name: "EloquentPoolApp", targets: ["EloquentPoolApp"]),
        // The XPC service is built as a regular executable target.
        // `scripts/bundle-app.sh` wraps the binary into an .xpc bundle
        // structure (Info.plist, Contents/MacOS layout) and codesigns
        // it with EloquentPoolRuntime.entitlements before placing the
        // bundle at EloquentPool.app/Contents/XPCServices/.
        // See spec §13.6 for why this packaging matters.
        .executable(name: "EloquentPoolRuntimeService", targets: ["EloquentPoolRuntimeService"]),
        .library(name: "EloquentPool", targets: ["EloquentPool"])
    ],
    dependencies: [
        // Intentionally empty for the scaffold. As features land,
        // pinned dependencies will be added here with exact versions.
        // Any added dependency must be reflected in the transparency
        // log (spec §18.1 -> "bundledRuntimes" and dep manifest).
    ],
    targets: [
        .target(
            name: "EloquentPool",
            dependencies: [],
            path: "Sources/EloquentPool"
        ),
        .executableTarget(
            name: "EloquentPoolApp",
            dependencies: ["EloquentPool"],
            path: "Sources/EloquentPoolApp"
        ),
        .executableTarget(
            name: "EloquentPoolRuntimeService",
            dependencies: ["EloquentPool"],
            path: "Sources/EloquentPoolRuntimeService"
        ),
        .testTarget(
            name: "EloquentPoolTests",
            dependencies: ["EloquentPool"],
            path: "Tests/EloquentPoolTests"
        )
    ]
)
