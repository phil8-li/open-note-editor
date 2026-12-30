# Compatibility

What was tested for version 0.3.0, how, and what was not.

## Runtimes

| Where | Tested | Result |
| --- | --- | --- |
| Node.js 22.24, 24.24, 26.8 | The whole test suite, a build, and an install from the archive | Passes |
| Node.js below 22 | Not tested | |
| macOS 27.2 on Apple Silicon | All of this page | |
| Linux | Only by CI, for each push (`.github/workflows/test.yml`). See its last run | |
| Windows | Not tested | |

`package.json` still asks for Node.js 24 or later, so npm warns on 22.

## Browsers

| Browser | Tested | How |
| --- | --- | --- |
| Chromium 153 | Yes | The mounted editor: open, type, format, proposals, sync, print, copy, long notes |
| Google Chrome 160 on macOS | Yes | The browser tests of this repository |
| The WebKit view of macOS (`WKWebView`) | In part | Long notes, scrolling, composed text through the text system of macOS, sync with IndexedDB |
| Safari, Firefox, browsers on phones and tablets | **No** | |

Not tested on any browser: a real input method such as Pinyin (Chromium's composition commands were used), a screen reader, a real microphone, a paper print.

## Frameworks and tools

| Tool | Tested |
| --- | --- |
| React 19.2, 19.3 | Yes. React 18 is not supported |
| Vite 8, Next.js 16.5 | The first sample of the README, built and opened in Chromium, with server rendering in Next.js |
| esbuild 0.28 | Yes, with `conditions: ["style"]` |
| TypeScript 5.9 and 7.1 | The samples of these pages, `strict`, `moduleResolution: "Bundler"`, with `skipLibCheck`. Without it, `lib` must have `ESNext`: a declaration of a dependency (`@shikijs/types`) uses newer names than `ES2023` |
| TypeScript with `NodeNext` | `./sync`, `./table-layout`, `./format-detector`, `./fast-justify`, `./local-voice`. `./core` and `./engine` need `skipLibCheck` |
| BlockNote 0.54.0, `@tiptap/pm` 3.31.3 | Pinned. Another version is not tested |

## What each entry needs

| Entry | Node.js | A browser | React | UI packages |
| --- | --- | --- | --- | --- |
| `./engine`, `./sync`, `./core`, `./table-layout`, `./format-detector` | Yes | Yes | No | No |
| `./react`, `./mobile-posture` | Import only | Yes | 19 | No |
| `./toolbar` | Import only | Yes | 19 | Open Icon Library |
| `./comments` | Import only | Yes | 19 | Both |
| `.` | Import and server rendering | Yes | 19 | Both |
| Speech server in `server/` | | | | A Mac with Apple Silicon, Python 3.12, `uv` |

npm installs React also for a project that uses only `./engine`, because it is a peer dependency. The code does not load it.

### Optional UI peer versions

This repository's `devDependencies`, lockfile, and browser CI suite pin and test `@phil8-li/open-design-system` `0.1.0` (`36762a7`) and `@phil8-li/open-icon-library` `0.1.0` (`07d136d`). Optional `peerDependencies` also accept `open-design-system` `^0.2.0` and `open-icon-library` `^0.2.0 || ^0.3.0`, verified in an isolated consumer install (TypeScript, esbuild browser bundle, SSR, and a mounted Chrome check in light and dark mode). `open-design-system` `0.2.0` (`833e919`) depends on `open-icon-library` `0.2.0` (`5c5d40e`): pairing it with `open-icon-library` `0.2.0` (`5c5d40e`) installs one icon copy, whereas pairing it with `open-icon-library` `0.3.0` (`3c4d038`) installs two copies (`0.3.0` at the root and `0.2.0` nested under the design system, adding 508 bytes gzip / 1,153 bytes raw JS in the test bundle) until the design system updates its own dependency.

## Data

| Written by | Read by | Result |
| --- | --- | --- |
| 0.2.0 | 0.3.0 | The JSON of a note stays the same, byte for byte. Test: `test/compatibility.test.mjs` |
| 0.3.0 | 0.2.0 | Works for notes that 0.2.0 can write. A block that 0.2.0 does not know stops its editor, as before. |
| 0.2.0, then 0.3.0, then 0.2.0 | | 500 random notes, and a mounted editor with voice records: no difference |
| A later version | 0.3.0 | Opens, keeps what it does not know, and says `newerThanReader` |

All 25 entries and all 262 names of 0.2.0 are still there. A test compares them.

## Sync

A device and a server must use the same block schema. Two versions of this package with the same schema version can share a note. Sync from 0.2.0 does not exist, so there is no older protocol.
