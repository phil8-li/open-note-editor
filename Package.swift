// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "NotesUI",
    platforms: [.iOS(.v18)],
    products: [.library(name: "NotesUI", targets: ["NotesUI"])],
    targets: [
        .target(name: "NotesCore", path: "ios/Sources/NotesCore"),
        .target(name: "NotesUI", dependencies: ["NotesCore"], path: "ios/Sources/NotesUI",
                resources: [.process("Transitions/NoteMotionShaders.metal")]),
        .testTarget(name: "NotesCoreTests", dependencies: ["NotesCore"], path: "ios/Tests/NotesCoreTests"),
        .testTarget(name: "NotesUITests", dependencies: ["NotesUI"], path: "ios/Tests/NotesUITests"),
    ],
    swiftLanguageModes: [.v6]
)
