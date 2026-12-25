# Contributing

Bug reports, fixes and tests are welcome. For a new feature, open an issue first and name two real uses.

## Set up

You need Node.js 24, and Chrome or Chromium for the browser tests.

```sh
git clone https://github.com/phil8-li/open-note-editor.git
cd open-note-editor
npm ci
npm run check
```

`npm run check` runs the types and all tests without a browser. [All commands](docs/TESTING.md#commands)

## Make a change

1. Write a test that fails. [Which file tests what](docs/TESTING.md#which-file-tests-what)
2. Change `src/`. The [invariants](docs/ARCHITECTURE.md#invariants) must hold.
3. Run `npm run build` and commit `dist/` with the source. The package is installed from a commit, so `dist/` is what people run. CI fails when a build changes it.
4. If you added a public name, run `node scripts/export-index.mjs` and describe it in the page of its entry. If a user can see the change, add it to `CHANGELOG.md`.
5. Run `npm run check` and `npm run test:integration`.

The demo with fixed format rules is at `http://127.0.0.1:8094` after `npm run demo`.

## The site

The pages are in `site/`, and the facts in `scripts/entity.json`. Read [DESIGN.md](DESIGN.md) before you change a page.

```sh
node scripts/aeo-gen.mjs
npm run build:site
npm run check:site
node scripts/aeo-audit.mjs
npm run serve:site
```

`aeo-gen.mjs` writes `index.md`, `setup.md`, `llms.txt`, `compare/`, `robots.txt` and `sitemap.xml`. Do not edit these by hand.

## The speech server

It needs a Mac with Apple Silicon and `uv`. The tests need no model.

```sh
node scripts/voice-server.mjs --check
cd server && uv run pytest test_server.py -q
```

## Pull requests and issues

- One change in one pull request, with its test. Say what you checked by hand and what you did not.
- A bug report needs the smallest note that shows it, the browser or Node.js version, and the steps. Use invented text.
- Contributions are under the [MIT License](LICENSE).
