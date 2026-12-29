#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${1:-$SCRIPT_DIR/../..}" && pwd)"

if [[ ! -f "$REPO_ROOT/Package.swift" ]]; then
  echo "ERROR: Package.swift not found at $REPO_ROOT" >&2
  exit 1
fi

echo "==> Inspecting NotesUI package manifest"
if grep -Eiq 'open-design-system|mobileui' "$REPO_ROOT/Package.swift"; then
  echo "ERROR: open-note-editor/Package.swift must not reference open-design-system or MobileUI" >&2
  exit 1
fi

MANIFEST_JSON="$(swift package --package-path "$REPO_ROOT" describe --type json)"
MANIFEST_JSON="$MANIFEST_JSON" python3 - <<'PY'
import json, os, sys

data = json.loads(os.environ["MANIFEST_JSON"])
name = data.get("name")
if name != "NotesUI":
    sys.exit(f"ERROR: expected package name 'NotesUI', got {name!r}")

deps = data.get("dependencies", [])
if deps:
    sys.exit(f"ERROR: NotesUI must have zero external dependencies, found: {deps}")

products = {p.get("name") for p in data.get("products", [])}
if "NotesUI" not in products:
    sys.exit(f"ERROR: public library product 'NotesUI' missing (found {sorted(products)})")

forbidden = {"open-design-system", "mobileui", "mobileuicore", "designtokens"}
raw = json.dumps(data).lower()
hits = sorted(tok for tok in forbidden if tok in raw)
if hits:
    sys.exit(f"ERROR: forbidden dependency/reference in NotesUI manifest: {hits}")

print(f"OK: manifest name={name}, products={sorted(products)}, dependencies=0")
PY

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/notesui-blank-consumer.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

CONSUMER_DIR="$WORK_DIR/BlankConsumer"
mkdir -p "$CONSUMER_DIR/Sources/BlankConsumer" "$CONSUMER_DIR/Tests/BlankConsumerTests"

REPO_ROOT="$REPO_ROOT" CONSUMER_DIR="$CONSUMER_DIR" python3 - <<'PY'
import json, os, pathlib

repo_root = os.path.realpath(os.environ["REPO_ROOT"])
consumer_dir = pathlib.Path(os.environ["CONSUMER_DIR"])

package_swift = f"""// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "BlankConsumer",
    platforms: [.iOS(.v18)],
    products: [
        .library(name: "BlankConsumer", targets: ["BlankConsumer"]),
    ],
    dependencies: [
        .package(path: {json.dumps(repo_root)}),
    ],
    targets: [
        .target(
            name: "BlankConsumer",
            dependencies: [
                .product(name: "NotesUI", package: {json.dumps(os.path.basename(repo_root).lower())}),
            ]
        ),
        .testTarget(
            name: "BlankConsumerTests",
            dependencies: ["BlankConsumer"]
        ),
    ],
    swiftLanguageModes: [.v6]
)
"""

consumer_swift = """import Foundation
import NotesUI

public enum BlankConsumerProbe {
    public static func verifyCore() throws -> Bool {
        let raw = \"\"\"
        [{"id":"p1","type":"paragraph","props":{},"content":[{"type":"text","text":"Hello","styles":{}}],"children":[]}]
        \"\"\".trimmingCharacters(in: .whitespacesAndNewlines)
        let data = Data(raw.utf8)
        let file = try NoteDocumentCodec.decode(data)
        guard file.blocks.count == 1, file.block(id: "p1")?.plainText == "Hello" else {
            return false
        }
        let encoded = try NoteDocumentCodec.encode(file)
        let decodedAgain = try NoteDocumentCodec.decode(encoded)
        guard decodedAgain == file else { return false }

        let scopeA = NoteScope(accountID: "acct-1", workspaceID: "ws-1")
        let scopeB = NoteScope(accountID: "acct-2", workspaceID: "ws-1")
        guard NoteDocumentKey(scope: scopeA, documentID: "1") != NoteDocumentKey(scope: scopeB, documentID: "1") else {
            return false
        }

        var nav = NotesNavigationState(root: .folder(id: "1"), path: [.note(id: "1", parentFolderID: "1")])
        guard nav.activeCollection == .folder(id: "1") else { return false }
        nav.path.removeAll()
        guard nav.current == .folder(id: "1") else { return false }

        let opID = NoteOperationID.make()
        guard !opID.rawValue.isEmpty else { return false }
        let caps: NotesCapabilities = [.read, .edit]
        guard caps.contains(.read) && !caps.contains(.archive) else { return false }

        return true
    }
}

#if canImport(UIKit)
import SwiftUI

private struct MinimalHost: NotesHost {
    func capabilities(for target: NotesTarget, in scope: NoteScope) async throws -> NotesCapabilities {
        [.read]
    }
    func library(in scope: NoteScope) async throws -> NotesLibrary {
        NotesLibrary(folders: [], items: [], capabilities: [.read])
    }
    func loadDocument(_ key: NoteDocumentKey) async throws -> NoteSnapshot {
        throw NoteFailure.notFound
    }
    func save(_ file: NoteFile, context: NoteOperationContext) async throws -> NoteSaveResult {
        throw NoteFailure.permissionDenied
    }
    func operationOutcome(_ context: NoteOperationContext) async throws -> NoteOperationOutcome {
        .unknown
    }
    func mutate(_ mutation: NoteItemMutation, items: [NoteOperationContext]) async throws -> [NoteItemResult] {
        []
    }
}

private actor MemoryDrafts: NoteDraftStoring {
    func save(_ draft: NoteDraft) async throws {}
    func load(_ key: NoteDocumentKey) async throws -> NoteDraft? { nil }
    func remove(_ key: NoteDocumentKey) async throws {}
    func keys(in scope: NoteScope) async throws -> [NoteDocumentKey] { [] }
}

public struct BlankConsumerView: View {
    @State private var navigation = NotesNavigationState()
    private let host = MinimalHost()
    private let drafts = MemoryDrafts()

    public init() {}

    public var body: some View {
        NotesFlow(
            host: host,
            drafts: drafts,
            scope: NoteScope(accountID: "acct-1", workspaceID: "ws-1"),
            navigation: $navigation,
            chrome: NativeNotesChrome()
        )
        .environment(\\.notesTheme, NotesTheme())
    }
}
#endif
"""

test_swift = """import XCTest
@testable import BlankConsumer

final class BlankConsumerTests: XCTestCase {
    func testCoreProbe() throws {
        XCTAssertTrue(try BlankConsumerProbe.verifyCore())
    }
}
"""

(consumer_dir / "Package.swift").write_text(package_swift, encoding="utf-8")
(consumer_dir / "Sources/BlankConsumer/Consumer.swift").write_text(consumer_swift, encoding="utf-8")
(consumer_dir / "Tests/BlankConsumerTests/BlankConsumerTests.swift").write_text(test_swift, encoding="utf-8")
PY

echo "==> Inspecting blank consumer manifest"
CONSUMER_JSON="$(swift package --package-path "$CONSUMER_DIR" describe --type json)"
CONSUMER_JSON="$CONSUMER_JSON" python3 - <<'PY'
import json, os, sys

data = json.loads(os.environ["CONSUMER_JSON"])
deps = data.get("dependencies", [])
if len(deps) != 1:
    sys.exit(f"ERROR: expected exactly 1 dependency in blank consumer, got {len(deps)}")
raw = json.dumps(data).lower()
for forbidden in ("open-design-system", "mobileui", "mobileuicore", "designtokens"):
    if forbidden in raw:
        sys.exit(f"ERROR: forbidden token {forbidden!r} in blank consumer manifest")
print("OK: blank consumer declares exactly 1 dependency (NotesUI)")
PY

UNAME_S="$(uname -s)"
if [[ "$UNAME_S" == "Darwin" ]]; then
  (
    cd "$CONSUMER_DIR"
    if [[ -n "${IOS_SIMULATOR_DESTINATION:-}" ]]; then
      echo "==> Building and testing BlankConsumer on $IOS_SIMULATOR_DESTINATION"
      xcodebuild test \
        -scheme BlankConsumer \
        -destination "$IOS_SIMULATOR_DESTINATION" \
        -derivedDataPath "$WORK_DIR/DerivedData" \
        -parallel-testing-enabled NO \
        CODE_SIGNING_REQUIRED=NO \
        DEVELOPMENT_TEAM="" \
        COMPILER_INDEX_STORE_ENABLE=NO \
        -quiet
    else
      echo "==> Building BlankConsumer for iOS Simulator via xcodebuild"
      xcodebuild build \
        -scheme BlankConsumer \
        -destination "generic/platform=iOS Simulator" \
        -derivedDataPath "$WORK_DIR/DerivedData" \
        CODE_SIGNING_REQUIRED=NO \
        DEVELOPMENT_TEAM="" \
        COMPILER_INDEX_STORE_ENABLE=NO \
        -quiet
    fi
  )
else
  echo "==> Building and testing BlankConsumer via swift test ($UNAME_S)"
  swift test --package-path "$CONSUMER_DIR"
fi

echo "OK: NotesUI blank consumer verification passed."
