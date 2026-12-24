# Troubleshooting

Find the symptom. For an error code, see [LIMITS.md](LIMITS.md).

## Install and build

**`npm install @phil8-li/open-note-editor` answers 404.** The package is not on the registry. Use the address in the [README](../README.md#install).

**npm warns about the engine `>=24`.** The tests pass on Node.js 22 too. It is a warning, not an error.

**"Module not found: @phil8-li/open-design-system".** You import `.`, the complete editor. Install the two UI packages, or import `./react`, `./core`, `./engine` or `./sync`, which do not need them.

**esbuild cannot resolve `@blocknote/mantine/style.css`.** Set `conditions: ["style"]`.

**TypeScript: "Cannot find module or type declarations for side-effect import of …css".** Add your bundler's client types, for example `"types": ["vite/client"]`.

**TypeScript: errors inside `@blocknote/core` with `NodeNext`.** Set `skipLibCheck`, or use `moduleResolution: "Bundler"`.

**TypeScript: `{ key, prosemirrorPlugins }` is not assignable to `ExtensionFactoryInstance`.** Wrap it: `createExtension({ key, prosemirrorPlugins })` from `@blocknote/core`.

**`@blocknote/core` or `@tiptap/pm` is not found in your own file.** Your package manager hides the dependencies of dependencies. Add them to your `package.json` in the versions of this package.

## The editor

**The block buttons cover the text.** Leave 56 px free at the left of the editor.

**No styles, or a toolbar without colors.** Import both stylesheets once: `@phil8-li/open-design-system/compiled-tailwind.css` and `@phil8-li/open-note-editor/style.css`.

**Dark mode is half dark.** Set the class `dark` on `<html>` and `theme="dark"` on `NoteEditor`.

**"This note cannot take files."** Pass `uploadFile` to `NoteEditor` when it is mounted.

**Words that are typed after a change of `editable` are not saved by your own code.** The editor has a new `prosemirrorView` then. Read it from `editorRef` each time. `createNoteSync` does this by itself.

**New content in `initialBlocks` does not show.** It is read once for each `noteId`. Give another `noteId`, or change the document through `editorRef`.

**The browser's search does not find a word in a long note.** The word is not in the page. Use `findNoteText`, or `windowing="off"`.

**"Unsupported block: … It is kept as saved."** The note has a block type that this version does not know. Nothing is lost. Update the app that shows it.

**A format is refused again and again.** The model writes other words. Send the instructions that `proposeNoteFormat` gives to your function, with a low temperature, and ask for JSON.

**The new plugin does nothing.** `extensions` is read when the editor is mounted. Set it in the first render, or give the editor a new `key`.

## The engine

**`duplicate`, but the blocks are not in the note.** Someone removed them or used undo. The id stays used. Use a new `operationId` for a new insert.

**`needs-hunk` for a hunk that looks independent.** It stands next to a block that an earlier hunk changes. Accept both, or use `{ at: "end" }`.

**`schema-rejected` for a block that looks right.** The type has another name, for example `bulletListItem` and not `bulletList`, or a property has a wrong value. The message names it. [All types](ENGINE.md#blocks-for-insert-and-replace)

**The same operation id applies twice after a reload.** The list of ids was not saved. [How](ENGINE.md#commit-once)

**`text-changed` with the right text.** `from` and `to` count UTF-16 units of the block's own text. A line break is one unit, and so is a mention.

## Sync

**`blocked` with `storage-failed` right after the start.** The storage has edits that were never loaded. Call `loadNoteSync` first and apply its `pending` steps, as in [SYNC.md](SYNC.md#in-the-editor).

**`blocked` with `version-gap` after a switch of the note.** One editor was used for two notes. Give each note its own `key`.

**Edits of others arrive late.** The package does not poll. Call `sync.notify()` when your server has news.

**The phase stays `syncing`.** A request has no answer and no time limit. Add one to your transport: `AbortSignal.timeout(15_000)`.

**`invalid-batch`: "Two editors use one client id."** The id comes from a user or a device and not from a page load. Use `crypto.randomUUID()` for each load.

## Voice

**The bar shows browser speech and not the local server.** The server does not run, or it is still loading. Run `node scripts/voice-server.mjs --check`, then `npm run voice:server`. A page on another host than `localhost` or `127.0.0.1` cannot use it.

**"Your last recording is not transcribed yet."** A recording waits. Press "Try again", "Save audio" or "Discard".

**`uv` changes `server/uv.lock`, or refuses it with `--locked`.** Your machine uses a package mirror. Set `UV_DEFAULT_INDEX=https://pypi.org/simple`, and do not commit a changed file. [Server guide](../server/README.md#lock-file)

## Tests

**The browser tests do not find Chrome.** Set `CHROME_BIN` to its path.

**`warm breakLines` fails.** It measures time and can fail on a very busy machine. Run it alone: `node --test --test-name-pattern="warm breakLines" test/fast-justify.test.mjs`.

**A test about `docs/EXPORTS.md`, a sample or an entry fails after a change.** Run `npm run build && node scripts/export-index.mjs`, and correct the page that the test names.
