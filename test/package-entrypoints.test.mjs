import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve, sep } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { demoDependencies } from "../scripts/demo-dependencies.mjs"
import { codeBlocks } from "./doc-samples.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const manifest = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"))
const uiPeers = ["@phil8-li/open-design-system", "@phil8-li/open-icon-library"]

function runNpm(args, cwd) {
  const command = process.env.npm_execpath ? process.execPath : "npm"
  const prefix = process.env.npm_execpath ? [process.env.npm_execpath] : []
  return execFileSync(command, [...prefix, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, npm_config_update_notifier: "false" },
  })
}

test("the standalone demo uses the documented asset and design releases", async () => {
  const readme = await readFile(resolve(root, "README.md"), "utf8")
  const install = readme.split(/^## Install\r?$/m)[1]?.split(/^## /m)[0]
  assert.ok(install, "README must have an Install section")
  const lock = JSON.parse(await readFile(resolve(root, "package-lock.json"), "utf8"))
  for (const peer of uiPeers) {
    const repo = peer.split("/")[1]
    const archive = install.match(
      new RegExp(`https://codeload\\.github\\.com/phil8-li/${repo}/tar\\.gz/[0-9a-f]{40}(?=\\s|$)`),
    )?.[0]
    assert.ok(archive, `README must document an immutable ${peer} archive`)
    assert.equal(manifest.devDependencies[peer], archive, peer)
    assert.equal(lock.packages[`node_modules/${peer}`].resolved, archive, peer)
  }
  const [design, icons] = uiPeers
  assert.equal(lock.packages[`node_modules/${design}`].dependencies[icons], manifest.devDependencies[icons])
  assert.deepEqual(
    Object.keys(lock.packages).filter(path => path.endsWith(`/node_modules/${icons}`)),
    [],
    "The design system and the demo must share one copy of the icon library",
  )
})

test("a narrow formatter import drops layout and transition engines, not stylesheet imports", async () => {
  assert.deepEqual(manifest.sideEffects, ["*.css"])
  const result = await build({
    stdin: { contents: 'export { proposeNoteFormat } from "./dist/core.js"', resolveDir: root },
    bundle: true, packages: "external", format: "esm", metafile: true, write: false,
  })
  const [output] = Object.values(result.metafile.outputs)
  assert.deepEqual(output.exports, ["proposeNoteFormat"])
  assert.ok(Object.keys(output.inputs).some(path => path.endsWith("auto-format-server.js")))
  assert.ok(Object.keys(output.inputs).every(path => !/(fast-justify|siri-wave-transition)\.js$/.test(path)))
})

test("the demo bundles just one Tiptap core for BlockNote core and React", async () => {
  const { metafile } = await build({
    stdin: { contents: 'export * from "@blocknote/core"; export * from "@blocknote/react"', resolveDir: root },
    plugins: [demoDependencies], bundle: true, format: "esm", metafile: true, write: false,
  })
  const copies = Object.keys(metafile.inputs).filter(path => /@tiptap\/core\/dist\/index\.js$/.test(path))
  assert.equal(copies.length, 1, copies.join(", "))
})

test("a rebuild never truncates a module already open in a sample process", async t => {
  const cwd = await mkdtemp(resolve(tmpdir(), "note-build-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await mkdir(resolve(cwd, "src"))
  await mkdir(resolve(cwd, "dist"))
  const file = resolve(cwd, "dist/block-actions.js")
  const original = "export const getNoteBlockSchema = () => 1"
  await writeFile(file, original)
  await writeFile(resolve(cwd, "src/block-actions.ts"), "export const getNoteBlockSchema = () => 2")
  const reader = await open(file)
  try {
    execFileSync(process.execPath, [resolve(root, "scripts/build-js.mjs")], { cwd })
    assert.match(await readFile(file, "utf8"), /=> 2/)
    assert.equal(await reader.readFile("utf8"), original)
  } finally {
    await reader.close()
  }
})

test("the consumer tarball includes every declared entry point", () => {
  const [pack] = JSON.parse(runNpm([
    "pack", "--dry-run", "--json", "--offline", "--ignore-scripts",
  ], root))
  const files = new Set(pack.files.map(file => file.path))
  assert.ok(files.size > 0)
  for (const [name, entry] of Object.entries(manifest.exports)) {
    for (const target of typeof entry === "string" ? [entry] : Object.values(entry)) {
      assert.ok(files.has(target.replace(/^\.\//, "")), `${name} must ship ${target}`)
    }
  }
})

test("installing the packed tarball outside the repo runs the README React and Node.js quick-starts verbatim", async () => {
  const readme = await readFile(resolve(root, "README.md"), "utf8")
  const section = readme.split(/^## Quick start: a note in Node\.js\r?$/m)[1]?.split(/^## /m)[0]
  assert.ok(section, "README must have a Node.js quick-start section")
  const blocks = codeBlocks(section)
  const scriptIndex = blocks.findIndex(block => block.language === "js")
  assert.ok(scriptIndex >= 0, "README Node.js quick-start must include a js block")
  const script = blocks[scriptIndex]
  const expected = blocks[scriptIndex + 1]
  assert.equal(expected?.language, "text", "README Node.js quick-start must include its printed output block")

  const sandbox = mkdtempSync(join(tmpdir(), "one-readme-install-"))
  const packDir = join(sandbox, "pack")
  const cacheDir = join(sandbox, "cache")
  const appDir = join(sandbox, "app")
  try {
    assert.ok(!resolve(appDir).startsWith(resolve(root) + sep), "install directory must live outside the repository")
    mkdirSync(packDir, { recursive: true })
    mkdirSync(cacheDir, { recursive: true })
    mkdirSync(appDir, { recursive: true })

    const [pack] = JSON.parse(runNpm([
      "pack", "--pack-destination", packDir, "--json", "--offline", "--ignore-scripts",
    ], root))
    const tarball = join(packDir, pack.filename)

    // The first example must work in an empty app, before the separate headless check.
    const ui = join(sandbox, "ui")
    mkdirSync(ui)
    const install = codeBlocks(readme).find(block => block.language === "sh" && block.text.includes("npm install"))
    const [, ...peers] = install.text.match(/https:\/\/[^\s]+/g)
    // Seed only version resolution so the offline install uses tarballs cached by npm ci.
    const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"))
    const archive = `file:../pack/${pack.filename}`
    const dependencies = {
      [manifest.name]: archive,
      react: manifest.devDependencies.react, "react-dom": manifest.devDependencies["react-dom"],
      ...Object.fromEntries(uiPeers.map((name, i) => [name, peers[i]])),
    }
    lock.packages[`node_modules/${manifest.name}`] = {
      version: pack.version, resolved: archive, integrity: pack.integrity, dependencies: manifest.dependencies,
      peerDependencies: manifest.peerDependencies, peerDependenciesMeta: manifest.peerDependenciesMeta,
    }
    lock.packages[""] = { dependencies }
    writeFileSync(join(ui, "package.json"), JSON.stringify({ dependencies }))
    writeFileSync(join(ui, "package-lock.json"), JSON.stringify(lock))
    // The repository lock marks the UI peers and their dependencies as dev-only.
    // Recalculate their roles against the consumer manifest before a production install.
    runNpm(["install", "--package-lock-only", "--offline", "--no-audit", "--no-fund", "--ignore-scripts"], ui)
    runNpm(["ci", "--offline", "--no-audit", "--no-fund", "--ignore-scripts", "--omit=dev"], ui)
    for (const peer of uiPeers) {
      assert.ok(existsSync(join(ui, "node_modules", peer, "package.json")), `README install must include ${peer}`)
    }
    assert.ok(!existsSync(join(ui, "node_modules", "esbuild")))
    const sample = codeBlocks(readme).find(block => block.language === "tsx")
    assert.match(sample.text, /export function Notes\(\)/)
    writeFileSync(join(ui, "notes.tsx"), sample.text)
    await build({
      stdin: { contents: 'import { Notes } from "./notes"; import { renderToString } from "react-dom/server"; console.log(renderToString(<Notes />))', resolveDir: ui, loader: "tsx" },
      bundle: true, platform: "node", conditions: ["style"], jsx: "automatic", outfile: join(ui, "render.cjs"), loader: { ".woff2": "file", ".woff": "file" },
    })
    assert.match(execFileSync(process.execPath, ["render.cjs"], { cwd: ui, encoding: "utf8" }), /<main/)

    // Pre-link only declared runtime dependencies and required peers from the workspace
    // (excluding devDependencies and optional @phil8-li UI peers) so npm install --offline
    // works deterministically even when the npm cache holds no registry packument metadata.
    const requiredPeers = Object.keys(manifest.peerDependencies ?? {})
      .filter(name => !manifest.peerDependenciesMeta?.[name]?.optional)
    const allowedDeps = [...Object.keys(manifest.dependencies ?? {}), ...requiredPeers]
    for (const name of allowedDeps) {
      assert.ok(!name.startsWith("@phil8-li/"), `unexpected workspace dependency ${name}`)
      const target = resolve(root, "node_modules", name)
      assert.ok(existsSync(target), `missing workspace dependency ${name}`)
      const link = join(appDir, "node_modules", name)
      mkdirSync(dirname(link), { recursive: true })
      symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir")
    }

    runNpm([
      "install", "--offline", "--cache", cacheDir, "--no-audit", "--no-fund", "--ignore-scripts", tarball,
    ], appDir)

    const installed = join(appDir, "node_modules", manifest.name)
    assert.ok(lstatSync(installed).isDirectory() && !lstatSync(installed).isSymbolicLink(), "tarball must be unpacked, not symlinked")
    for (const peer of uiPeers) {
      assert.equal(existsSync(join(appDir, "node_modules", peer)), false, `optional peer ${peer} must stay absent`)
    }
    assert.equal(existsSync(join(appDir, "node_modules", "esbuild")), false, "devDependencies must stay absent")

    writeFileSync(join(appDir, "agent.mjs"), script.text, "utf8")
    const env = { ...process.env, NO_COLOR: "1" }
    delete env.FORCE_COLOR
    const stdout = execFileSync(process.execPath, ["agent.mjs"], { cwd: appDir, encoding: "utf8", env })
    assert.equal(stdout, expected.text)
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
})

async function externalImports(entry) {
  const result = await build({
    entryPoints: [resolve(root, manifest.exports[entry].default)],
    bundle: true,
    packages: "external",
    platform: "neutral",
    metafile: true,
    write: false,
  })
  return Object.values(result.metafile.outputs).flatMap(output => output.imports.map(item => item.path))
}

test("headless and hosted entries stay independent of the standalone UI peers", async () => {
  assert.equal(manifest.peerDependencies["@phil8-li/open-design-system"], "^0.1.0 || ^0.2.0")
  assert.equal(manifest.peerDependencies["@phil8-li/open-icon-library"], "^0.1.0 || ^0.2.0 || ^0.3.0")
  for (const peer of uiPeers) {
    assert.ok(manifest.peerDependencies[peer])
    assert.equal(manifest.peerDependenciesMeta[peer].optional, true, peer)
    assert.equal(manifest.dependencies[peer], undefined, peer)
  }
  const core = await externalImports("./core")
  const hosted = await externalImports("./react")
  assert.equal((await exportedNames("./react")).has("NoteFormattingToolbarController"), false)
  assert.deepEqual([...(await exportedNames("./toolbar"))], ["NoteFormattingToolbarController"])
  assert.ok((await externalImports("./toolbar")).includes("@phil8-li/open-icon-library/react"))
  const standalone = await externalImports(".")
  assert.ok(core.includes("@tiptap/pm/model"))
  assert.ok(hosted.includes("@blocknote/mantine"))
  for (const peer of uiPeers) {
    assert.ok(standalone.includes(`${peer}/react`), peer)
    for (const imports of [core, hosted]) {
      assert.ok(imports.every(path => path !== peer && !path.startsWith(`${peer}/`)), peer)
    }
  }
  for (const entry of ["./react", "./toolbar"]) {
    const client = await readFile(resolve(root, manifest.exports[entry].default), "utf8")
    assert.match(client, /^"use client";/)
  }
})

async function exportedNames(entry) {
  const result = await build({
    entryPoints: [resolve(root, manifest.exports[entry].default)],
    bundle: true,
    packages: "external",
    platform: "neutral",
    format: "esm",
    metafile: true,
    write: false,
  })
  return new Set(Object.values(result.metafile.outputs).flatMap(output => output.exports))
}

test("v2 entry points ship the Siri Wave engine, the content-transform engine, and the format detector", async () => {
  for (const [name, target] of [
    ["./ink", { types: "./dist/ink-transition.d.ts", default: "./dist/ink-transition.js" }],
    ["./siri-wave", { types: "./dist/siri-wave-transition.d.ts", default: "./dist/siri-wave-transition.js" }],
    ["./content-transform", { types: "./dist/content-transform.d.ts", default: "./dist/content-transform.js" }],
    ["./format-detector", { types: "./dist/format-detector.d.ts", default: "./dist/format-detector.js" }],
  ]) {
    assert.deepEqual(manifest.exports[name], target, name)
  }
  assert.equal(manifest.exports["./siri-wave.css"], "./src/siri-wave-transition.css")
  assert.ok(manifest.files.includes("src/siri-wave-transition.css"), "the packed tarball includes the Siri Wave stylesheet")

  // The engines are pure TS: no React, BlockNote, design-system or icon imports at all.
  for (const entry of ["./siri-wave", "./gemini", "./blueprint", "./ink", "./content-transform", "./format-detector", "./transitions"]) {
    assert.deepEqual(await externalImports(entry), [], `${entry} has zero runtime dependencies`)
  }

  const engine = ["runSiriWaveTransform", "startSiriWaveAnticipation", "disposeSiriWaveGlPool", "SIRI_WAVE_DURATION_MS", "SIRI_WAVE_BANNED_SELECTORS"]
  const content = ["extractContentUnits", "matchContentUnits", "createStyleLedger", "runReducedMotionCrossfade"]
  const detector = ["detectFormatOpportunities", "detectSelectionFormatOpportunity"]
  const dispatcher = ["runFormatTransition", "FORMAT_TRANSITION_STYLES", "normalizeFormatTransitionStyle", "startSiriWaveAnticipation"]
  const surfaces = {
    ".": ["runInkTransform", "startInkAnticipation", ...engine, ...content, ...detector, ...dispatcher, "NoteEditor"],
    "./react": ["runInkTransform", "startInkAnticipation", ...engine, ...content, ...detector, ...dispatcher],
    "./core": [...engine, ...content, ...detector, "createScopedNoteFormatTransaction", "createSelectionNoteFormatTransaction"],
  }
  for (const [entry, names] of Object.entries(surfaces)) {
    const exported = await exportedNames(entry)
    for (const name of names) assert.ok(exported.has(name), `${entry} must export ${name}`)
  }
})

test("the demo keeps on-demand features off the initial import graph", async () => {
  const { metafile } = await build({
    absWorkingDir: root, entryPoints: ["examples/demo.tsx"], outdir: "out", bundle: true, splitting: true,
    format: "esm", packages: "external", loader: { ".css": "empty" }, metafile: true, write: false,
  })
  const initial = new Set(["out/demo.js"])
  for (const path of initial) {
    for (const dependency of metafile.outputs[path].imports) {
      if (!dependency.external && dependency.kind !== "dynamic-import") initial.add(dependency.path)
    }
  }
  const paths = [...initial].flatMap(path => Object.keys(metafile.outputs[path].inputs))
  assert.ok(paths.includes("src/note-editor.tsx"))
  for (const path of ["voice-mode.tsx", "voice-format.ts", "voice-runtime.tsx", "local-voice-provider.ts",
    "content-transform.ts", "siri-wave-transition.ts", "gemini-transition.ts", "blueprint-transition.ts", "ink-transition.ts",
    "inert-editor-shell.ts", "format-tooltip.tsx", "block-menu.tsx", "selection-toolbar.tsx", "insert-menu.tsx",
    "link-toolbar.tsx", "color-menu.tsx"]) {
    assert.ok(metafile.inputs[`src/${path}`], `${path} should be reachable`)
    assert.ok(!paths.includes(`src/${path}`), `${path} is loaded before interaction`)
  }
  // Phone chrome is a separate demo entry that demo.js fetches on phone postures only.
  assert.ok(!paths.some(path => path.startsWith("examples/mobile/")), "the mobile shell stays off the desktop graph")
  const demoBuild = await readFile(resolve(root, "scripts/build-demo.mjs"), "utf8")
  assert.match(demoBuild, /"examples\/mobile\/mobile-shell\.tsx"/, "the demo build emits mobile-shell.js")
})

test("the mobile posture entry depends on React alone and ships its Liquid Glass stylesheet", async () => {
  assert.deepEqual([...new Set(await externalImports("./mobile-posture"))], ["react"])
  assert.equal(manifest.exports["./mobile-glass.css"], "./src/mobile-glass.css")
  assert.ok(manifest.files.includes("src/mobile-glass.css"), "the packed tarball includes the glass stylesheet")
  const css = await readFile(resolve(root, "src/mobile-glass.css"), "utf8")
  // Pills and circles must opt out of a global squircle corner shape.
  assert.match(css, /\.one-lg-pill, \.one-lg-circle[^{]*\{[^}]*corner-shape: round/)
  for (const query of ["prefers-reduced-transparency: reduce", "forced-colors: active", "prefers-reduced-motion: reduce"]) {
    assert.ok(css.includes(query), `glass layer handles ${query}`)
  }
})

test("the ./engine entry stays free of React, Mantine and UI peers and ships the headless example", async () => {
  assert.deepEqual(manifest.exports["./engine"], {
    types: "./dist/engine/index.d.ts",
    default: "./dist/engine/index.js",
  })
  assert.ok(manifest.files.includes("examples/headless-engine.mjs"))

  const engineImports = await externalImports("./engine")
  assert.deepEqual(engineImports.filter(path => path.startsWith("node:")), [], "./engine also runs in a browser")
  for (const forbidden of ["react", "react-dom", "@blocknote/react", "@blocknote/mantine", ...uiPeers]) {
    assert.ok(
      engineImports.every(path => path !== forbidden && !path.startsWith(`${forbidden}/`)),
      `./engine must not import ${forbidden} (saw ${engineImports.join(", ")})`,
    )
  }

  const exported = await exportedNames("./engine")
  for (const name of [
    "getNoteBlockSchema",
    "createDeleteBlocksTransaction",
    "createDuplicateBlocksTransaction",
    "createBlockAlignmentTransaction",
    "NOTE_FORMAT",
    "NOTE_SCHEMA_VERSION",
    "openNote",
    "noteBlocks",
    "migrateNote",
    "noteToMarkdown",
    "findNoteText",
    "applyNoteOperations",
    "createNoteOperationLedger",
    "noteOperationLedgerRecord",
    "createNoteProposal",
    "extendNoteProposal",
    "appendNoteProposalText",
    "finishNoteProposal",
    "createNoteFormatProposal",
    "checkNoteProposal",
    "previewNoteProposal",
    "acceptNoteProposal",
    "rejectNoteProposal",
    "bindNoteProvenance",
    "readNoteProvenance",
    "reviewNoteProposal",
    "relocateNoteHunk",
    "createNoteAnchor",
    "mapNoteAnchor",
    "resolveNoteAnchor",
    "createNoteSession",
    "NoteDocumentError",
    "NoteOperationError",
    "NoteProposalError",
  ]) {
    assert.ok(exported.has(name), `./engine must export ${name}`)
  }

  // Run the headless example directly with node (this checkout path contains a space).
  const stdout = execFileSync(process.execPath, [resolve(root, "examples/headless-engine.mjs")], {
    cwd: root,
    encoding: "utf8",
  })
  assert.match(stdout, /Headless engine OK/)
})

test("the ./sync entry ships with its example and does not load the editor", async () => {
  assert.deepEqual(manifest.exports["./sync"], { types: "./dist/sync.d.ts", default: "./dist/sync.js" })
  assert.ok(manifest.files.includes("examples/offline-note.mjs"))
  assert.ok((await externalImports("./sync")).every(path => path.startsWith("@tiptap/pm/")))
  assert.deepEqual([...await exportedNames("./sync")].sort(), [
    "NoteSyncError", "createNoteAuthority", "createNoteSync", "loadNoteSync", "nextNoteBatch", "noteSyncPlugin", "receiveNoteBatches", "unsentNoteSteps",
  ])
  const stdout = execFileSync(process.execPath, [resolve(root, "examples/offline-note.mjs")], { cwd: root, encoding: "utf8" })
  assert.match(stdout, /Restored on both devices/)
})

test("the client library only imports React and ships its example and Rare UI notice", async () => {
  assert.deepEqual(manifest.exports["./library"], { types: "./dist/library.d.ts", default: "./dist/library.js" })
  assert.match(await readFile(resolve(root, "dist/library.js"), "utf8"), /^"use client"/)
  assert.deepEqual([...new Set(await externalImports("./library"))].sort(), ["react", "react/jsx-runtime"])
  for (const name of ["Folder", "FolderRow", "NoteCard", "NoteLibrary"]) assert.ok((await exportedNames("./library")).has(name))
  for (const file of ["src/LICENSE-rare-ui.txt", "examples/library.tsx"]) assert.ok(manifest.files.includes(file))
  const notice = await readFile(resolve(root, "src/LICENSE-rare-ui.txt"), "utf8")
  assert.match(notice, /Copyright \(c\) 2026 Swami Malode/)
  assert.ok((await readFile(resolve(root, "LICENSE"), "utf8")).includes(notice))
})
