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
