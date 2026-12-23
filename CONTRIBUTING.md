# Contributing to Open Note Editor

Thank you for your interest in contributing to **Open Note Editor** (`@phil8-li/open-note-editor`).

## Prerequisites

- **Node.js 24 or later** (required by `package.json#engines`)
- For the optional local voice server in `server/`: **Apple Silicon Mac**, **Python 3.12**, and **uv**

## Setup and verification

Install dependencies and run the build and JavaScript test suite (28 files, 358 test cases):

```sh
npm ci
npm test
```

`npm test` builds JS via `node scripts/build-js.mjs --ensure-types` and runs `node --test test/*.test.mjs`. Run `npm run check` to include `tsc --noEmit`.

### Keep `dist/` synchronized

Because this package is currently installed directly from pinned GitHub tarballs (`codeload.github.com`), compiled files under `dist/` are committed to the repository. Whenever you modify files under `src/`, run `npm run build` (or `npm test`) and include the updated `dist/` output in your commit. Do not modify `package.json#files` or `package.json#exports` without updating `test/package-entrypoints.test.mjs`.

### Local demo

```sh
npm run demo
```

This bundles `examples/demo.tsx` into `.demo/` and serves `http://127.0.0.1:8094` using the deterministic client-side formatter.

### Optional local voice server

```sh
node scripts/voice-server.mjs --check
npm run demo:voice
```

To run the Python voice-server unit tests (61 static test cases; no GPU or model download required):

```sh
cd server && uv run pytest test_server.py -q
```

### Static landing page (`site/`)

Landing-page sources live in `site/` and build into the gitignored `.site/` directory:

```sh
npm run build:site
npm run check:site
npm run serve:site
```

See `DESIGN.md` for token parity, accessibility, and static-hosting rules before editing `site/`.

## Pull requests and issues

- Open an issue with a minimal note snippet, browser or Node version, and steps to reproduce when reporting bugs.
- Keep pull requests focused on one change and include or update tests covering the behavior.
- Describe any API change to `src/core.ts`, transitions, or `NoteEditor` props clearly in the pull request description.

## License

Contributions to this repository are licensed under the [MIT License](LICENSE). Note that upstream runtime dependencies `@blocknote/core`, `@blocknote/mantine`, and `@blocknote/react` are licensed under MPL-2.0.
