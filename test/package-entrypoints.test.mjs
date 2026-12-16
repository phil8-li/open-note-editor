import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

const root = fileURLToPath(new URL("../", import.meta.url))
const manifest = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"))
const uiPeers = ["@phil8-li/open-design-system", "@phil8-li/open-icon-library"]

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

test("the consumer tarball includes every declared entry point", () => {
  const command = process.env.npm_execpath ? process.execPath : "npm"
  const prefix = process.env.npm_execpath ? [process.env.npm_execpath] : []
  const [pack] = JSON.parse(execFileSync(command, [
    ...prefix, "pack", "--dry-run", "--json", "--offline", "--ignore-scripts",
  ], { cwd: root, encoding: "utf8" }))
  const files = new Set(pack.files.map(file => file.path))
  assert.ok(files.size > 0)
  for (const [name, entry] of Object.entries(manifest.exports)) {
    for (const target of typeof entry === "string" ? [entry] : Object.values(entry)) {
      assert.ok(files.has(target.replace(/^\.\//, "")), `${name} must ship ${target}`)
    }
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
  for (const peer of uiPeers) {
    assert.ok(manifest.peerDependencies[peer])
    assert.equal(manifest.peerDependenciesMeta[peer].optional, true, peer)
    assert.equal(manifest.dependencies[peer], undefined, peer)
  }
  const core = await externalImports("./core")
  const hosted = await externalImports("./react")
  const standalone = await externalImports(".")
  assert.ok(core.includes("@tiptap/pm/model"))
  assert.ok(hosted.includes("@blocknote/mantine"))
  for (const peer of uiPeers) {
    assert.ok(standalone.includes(`${peer}/react`), peer)
    for (const imports of [core, hosted]) {
      assert.ok(imports.every(path => path !== peer && !path.startsWith(`${peer}/`)), peer)
    }
  }
  const client = await readFile(resolve(root, manifest.exports["./react"].default), "utf8")
  assert.match(client, /^"use client";/)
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
    ["./siri-wave", { types: "./dist/siri-wave-transition.d.ts", default: "./dist/siri-wave-transition.js" }],
    ["./content-transform", { types: "./dist/content-transform.d.ts", default: "./dist/content-transform.js" }],
    ["./format-detector", { types: "./dist/format-detector.d.ts", default: "./dist/format-detector.js" }],
  ]) {
    assert.deepEqual(manifest.exports[name], target, name)
  }
  assert.equal(manifest.exports["./siri-wave.css"], "./src/siri-wave-transition.css")
  assert.ok(manifest.files.includes("src/siri-wave-transition.css"), "the packed tarball includes the Siri Wave stylesheet")

  // The engines are pure TS: no React, BlockNote, design-system or icon imports at all.
  for (const entry of ["./siri-wave", "./gemini", "./blueprint", "./content-transform", "./format-detector", "./transitions"]) {
    assert.deepEqual(await externalImports(entry), [], `${entry} has zero runtime dependencies`)
  }

  const engine = ["runSiriWaveTransform", "startSiriWaveAnticipation", "SIRI_WAVE_DURATION_MS", "SIRI_WAVE_BANNED_SELECTORS"]
  const content = ["extractContentUnits", "matchContentUnits", "createStyleLedger", "runReducedMotionCrossfade"]
  const detector = ["detectFormatOpportunities", "detectSelectionFormatOpportunity"]
  const dispatcher = ["runFormatTransition", "FORMAT_TRANSITION_STYLES", "normalizeFormatTransitionStyle", "startSiriWaveAnticipation"]
  const surfaces = {
    ".": [...engine, ...content, ...detector, ...dispatcher, "NoteEditor"],
    "./react": [...engine, ...content, ...detector, ...dispatcher],
    "./core": [...engine, ...content, ...detector, "createScopedNoteFormatTransaction", "createSelectionNoteFormatTransaction"],
  }
  for (const [entry, names] of Object.entries(surfaces)) {
    const exported = await exportedNames(entry)
    for (const name of names) assert.ok(exported.has(name), `${entry} must export ${name}`)
  }
})
