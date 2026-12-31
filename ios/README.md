# NotesUI for iOS

A Swift package for iOS 18 with the same notes as the web editor: a library with folders, an editor on TextKit 2, comments, a format that a person reviews, and drafts that survive a restart. It has no dependencies. Notes use the JSON of `./engine`, and content that this version does not know is kept as it is.

**Status.** The core is tested on Linux and compared with the web engine. The views are written for Xcode 16 and iOS 18. Each statement below that needs a device says so.

[Phone editing behavior and standalone editor hooks](../docs/NATIVE-IOS.md)

## Install

Add this repository in Xcode with *Add Package Dependencies*, or in `Package.swift`:

```swift
dependencies: [
    .package(url: "https://github.com/phil8-li/open-note-editor.git", branch: "main")
],
targets: [
    .target(name: "App", dependencies: [.product(name: "NotesUI", package: "open-note-editor")])
]
```

`import NotesUI` also gives you the types of the core. It imports no UIKit or SwiftUI there, so the core also runs in tests on Linux.

## Use

```swift
import NotesUI
import SwiftUI

struct NotesTab: View {
    let host: any NotesHost          // your server or database
    let drafts: any NoteDraftStoring // for example NoteOfflineDraftStore(directory:)
    let scope: NoteScope             // account and workspace
    @State private var navigation = NotesNavigationState()

    var body: some View {
        NotesFlow(host: host, drafts: drafts, scope: scope, navigation: $navigation)
            .id(scope) // another account starts with nothing of the last one
    }
}
```

- `NotesFlow` owns the only `NavigationStack` of its area. Your app owns `navigation`, so a sidebar can change it.
- Without `onNotesFeedback`, a banner shows each message with its undo. With it, NotesUI shows and announces nothing, and your app does.
- An undo of a move or archive stays valid while the account is the same. An undo of a format ends with the next edit, and when the note closes.
- `NoteTextEditor`, `FormatReview` and `DictationReview` also work alone.
- `EnvironmentValues.notesTheme` has the colors and `EnvironmentValues.notesStrings` every built-in text.
- A `NotesChromeAdapter` draws navigation, bottom bar and context menus with your own components. Keep one adapter type for the life of a `NotesFlow`. The default is `NativeNotesChrome`.
- With your own editor page, create one `NoteDocumentSession` for a note and call `close()` when it leaves the screen.

## Format transitions

Auto Format transitions run on Metal in `NotesUI/Transitions/` using timing, geometry, and seeded noise generated from `src/motion-spec.ts` into `NotesCore`. Three styles ship on iOS: `.siriWave` (default, 980 ms forward / 680 ms reverse), `.blueprint` (900 / 640 ms), and `.ink` (520 / 440 ms). `NoteFormatTransitionStyle(parsing:)` accepts web names and maps `"siri"`, `"waves"`, or unknown strings to `.siriWave`. `gemini` is web-only.

```swift
NotesFlow(host: host, drafts: drafts, scope: scope, navigation: $navigation)
    .noteFormatTransitionStyle(.ink)
```

- Set `.noteFormatTransitionStyle(_:)` or `EnvironmentValues.noteFormatTransitionStyle` on a `NotesFlow` or `NoteTextEditor`. The default is `.siriWave`.
- Standalone `NoteTextEditor` hosts can drive press anticipation and transitions through `NoteEditorCommands`: `beginFormatPress(at:radius:force:)`, `cancelFormatPress()`, `prepareFormatTransition()`, `cancelFormatTransition()`, and `playFormatTransition(revision:promotedIDs:completion:)`.
- To attach the same transitions to your own TextKit 2 `UITextView`, keep a `@MainActor` `NoteTextFormatTransitionController(textView:style:)` and call `beginPress(at:radius:force:)`, `endPress(cancelled:)`, `perform(in:origin:seed:changes:completion:)`, or `cancel()`. Check `isRunning` to inspect active playback.
- **Fallbacks and cancellation.** When Metal is unavailable or the capture cannot start, `NoteHeadingTransition` / `NoteHeadingGlyphOverlay` serves as the fallback and the formatted text stays live. If the first frame is not ready within 250 ms, the transition skips straight to the finished text. Typing, touch, IME composition, outside edits, width or orientation changes, scrolling past the captured 160 pt margin, and backgrounding settle the text immediately. With Reduce Motion enabled, every style collapses to a 160 ms opacity crossfade.
- **120 Hz on iPhone.** The controller requests a high preferred frame rate range on `CADisplayLink`, and a Swift package cannot edit your app's `Info.plist`. Add `CADisableMinimumFrameDurationOnPhone = YES` to your app target's `Info.plist` to unlock 120 Hz on ProMotion iPhones.
- **Single-source parity.** Run `node scripts/sync-motion-spec.mjs --check` to verify `ios/Sources/NotesCore/NoteMotionSpec.generated.swift` and the generated constant block inside `ios/Sources/NotesUI/Transitions/NoteMotionShaders.metal` match `src/motion-spec.ts`. `swift test` checks the 207-seed × 12-timestamp `test/fixtures/motion-vectors.json` vectors in `MotionParityTests` on Linux. Metal shader picture tests (`MotionMetalPictureTests`) run on macOS/iOS Simulator via Xcode. See [docs/AUTO-FORMAT-MOTION.md](../docs/AUTO-FORMAT-MOTION.md).

## Folders and cards

`NotesFlow` already shows native folder and note previews. For a custom list, use the same views without a model:

```swift
VStack(alignment: .leading) {
    NoteFolderRow {
        NoteFolderView(name: "Reading", count: 3)
        NoteFolderView(name: "Weather", count: 1, state: .open)
    }
    NoteCardView(title: "Travel", excerpt: "A rainy day", date: .now,
                 thumbnail: Image(systemName: "cloud.rain"))
}
```

Wrap a view in a `Button` to open it. `NoteFolderRow` chooses compact art below 768 points. `NoteFolderView` also accepts an explicit `.desktop`, `.phone` or `.compact` size and `reservesMenuSpace: true` for a permanent control. The three states are `.closed`, `.open` and `.receiving`. Use `NoteCardView(item:)` for a `NoteItem`. `PaperSquircle(radius:)` exposes the same fourth-power corners for your own overlays. `NoteFolderGeometry` in the core projects the moving lip and samples the incoming card without importing SwiftUI.

## What your app provides

`NotesHost` is the only way out. Nothing here opens a network connection.

| Call | Needed for | Without it |
| --- | --- | --- |
| `capabilities(for:in:)`, `library(in:)`, `loadDocument(_:)`, `save(_:context:)`, `operationOutcome(_:)`, `mutate(_:items:)` | Everything | Required |
| `createNote(in:scope:operationID:file:)` | New note, "Save mine as a copy" | `NoteFailure.unsupported` |
| `shareLink(for:in:)` | Share. The audience is shown first | `NoteFailure.unsupported` |
| `uploadAttachment(_:)` | Photos and files | `NoteFailure.unsupported` |
| `authorizeFormat(_:)`, `formatPlan(for:)` | "Format note" | `NoteFailure.unsupported` |
| `commentThreads(for:)`, `commit(_:context:)` | Comments | `NoteFailure.unsupported` |

Rules for a host:

1. **Check each permission yourself.** NotesUI asks for the capabilities again directly before every write, but a disabled button is no permission check.
2. **Apply an `operationID` once,** and give the same answer the second time. Answer `operationOutcome` from that record.
3. **Compare `context.baseVersion`** with the current version. If they differ, return `.conflict` and write nothing. Versions are opaque: NotesUI only checks if two are equal.
4. **Throw `NoteFailure.timedOut` when the answer is lost,** and `.offline` when nothing was sent. The first one is asked for later, the second one is sent again.
5. **Ask before text leaves the device** in `authorizeFormat`. The review sheet is already open then, so show your question above it.
6. **Read `file.title` in `save`.** It is an extra key of the note file. An empty title is `""`.
7. **Return one result for each note** from `mutate`, also when some fail.
8. **Move the places of comments when you save.** For each stored anchor, keep `anchor.mapped(from: oldFile, to: newFile)`. Otherwise the next reader finds an old place with new words.

Capabilities decide what is shown: `.read`, `.edit`, `.create`, `.move`, `.archive`, `.restore`, `.share`, `.copyLink`, `.favorite`, `.attach`, `.format`, `.comment`, `.resolveComment`, `.deleteAnyComment`. `.dictate` and `.versions` are for your own controls.

## What happens to an edit

| State | Meaning |
| --- | --- |
| `clean`, `dirty` | Saved, or not yet |
| `saving` | On its way. What you type now stays `dirty` |
| `pendingConfirmation` | Sent, but the answer was lost. A retry first asks for the outcome |
| `failed` | Not saved. The draft is kept, and a retry uses the same operation id |
| `conflict` | The server has another version. The person keeps one, or saves the own one as a copy |
| `readOnly` | No right to edit, archived, or made by a newer format |

If the device cannot keep a draft either, the note says so and stays open in memory. A damaged draft file is put aside with the ending `.damaged`.

For offline heading previews, call `NoteFormatEngine.localHeadingCandidates(in:selection:protection:)` with the current block protection. A caret considers the whole note. A selection restricts the proposed headings and keeps surrounding text as context. Confirm before applying, then check the document revision, permission and composition again.

A save, a format, an undo and a change from elsewhere wait while an input method composes a word.

## From the web editor

Store the note as it is. `NoteDocumentCodec.decode` reads a `NoteFile` and also a bare array of blocks, and `encode` writes the form that was read, with the same key order and number text. `operationLedger` is never changed, and each save adds its id to `appliedOperations`. A bare array has no place for a title and for applied operations: its title is read only, and after a restart nobody knows which operation ids it has.

Two forms are refused or protected, because an edit could lose something: an object with the same key twice does not open, and of two blocks with one id the second one gets a new id when it is edited.

To go back, open the same JSON on the web. No migration is needed in either direction.

## Not supported

- **Offline library.** An open note keeps its draft. The list of notes itself is not stored.
- **Live editing by several people.** `./sync` has no native client. Two editors of one note give a conflict.
- **Preview of images, video and audio.** The editor shows a card with the name and caption, and loads nothing.
- **Tables:** the text of a cell can be edited, in a sheet. Rows, columns and merged cells cannot be changed.
- **Speech.** Your app records and recognizes. `DictationReview` shows the transcript, and `NoteDocumentSession.insert(_:)` puts the edited text into the note.
- **Drag of text** inside the editor, and the three-finger undo gesture. The undo button and Command-Z work.
- **Migrations** of the note format. A newer format opens read only.
- A format takes up to 300 blocks and 60,000 characters. Undo keeps 100 steps.
- macOS, watchOS, tvOS and visionOS.

## Check it

```sh
swift test                                   # Linux: core, about 10 seconds
node ios/Scripts/verify-e11-roundtrip.mjs    # web -> native -> web, needs npm ci
```

On a Mac, `swift test` would build for macOS, where the package has no target. Use a simulator:

```sh
xcodebuild test -scheme NotesUI -destination 'platform=iOS Simulator,name=<a device of xcrun simctl list>'
```

The example app uses only this package. All of its data is made up, and it can break its own server on purpose:

```sh
ios/Examples/NotesStandalone/generate.sh     # needs XcodeGen
xcodebuild test -project ios/Examples/NotesStandalone/NotesStandalone.xcodeproj -scheme NotesStandalone \
  -destination 'platform=iOS Simulator,name=<a device>'
```

Launch arguments: `offline`, `timeout`, `revoked`, `conflict`, `stale`, `partial`. `pop-probe` shows how many edge swipes were canceled and finished, for the UI tests.

### What no test covers

A real device, VoiceOver as a person uses it, a real input method, a hardware keyboard, memory over hours, scrolling, peak memory, Metal GPU frame time / 120 Hz missed-frame counts on hardware, and the time from a key to the screen on a device. On Linux, `swift test` compiles and tests `NotesCore` (including `MotionParityTests`) without UIKit or Metal runtime execution; the `NotesUI` Metal shaders and `FormatTransitionTests` require macOS with Xcode 16 and an iOS 18 simulator (`.github/workflows/ios-xcode.yml`). The benchmarks in `swift test` measure only the JSON and the operations on the machine that runs them. One hosted test prints the time from a key to the layout in a simulator.
