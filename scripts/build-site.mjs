#!/usr/bin/env node
// Builds the static GitHub Pages landing site + code-split interactive playground
// + full-screen /demo/ route from site/ into gitignored .site/.
//
// Two esbuild passes keep the initial hero bundle (app.js) completely free of
// React / BlockNote / ProseMirror bytes, while playground.tsx and demo/demo-app.tsx
// share common chunks under .site/chunks/.

import { build } from "esbuild"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const SITE_SRC = path.join(ROOT, "site")
const OUT_DIR = path.join(ROOT, ".site")

const STATIC_FILES = [
  "index.html",
  "styles.css",
  "favicon.ico",
  "favicon.svg",
  "family-motion.js", // The comparison page uses just the shared shell.
  "track.js",
  "index.md",
  "setup.md",
  "llms.txt",
  "llms-full.txt",
  "robots.txt",
  "sitemap.xml",
  "demo/index.html",
  "compare/index.html",
  "compare/index.md",
]

const OPTIONAL_STATIC_FILES = [
  "404.html",
]

function copyIfExists(rel) {
  const src = path.join(SITE_SRC, rel)
  if (!fs.existsSync(src)) return false
  const dst = path.join(OUT_DIR, rel)
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.copyFileSync(src, dst)
  return true
}

function copyDirIfExists(rel) {
  const src = path.join(SITE_SRC, rel)
  if (!fs.existsSync(src)) return
  const dst = path.join(OUT_DIR, rel)
  fs.cpSync(src, dst, { recursive: true })
}

function formatKiB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`
}

async function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true })
  fs.mkdirSync(OUT_DIR, { recursive: true })

  // Pass 1: Lean hero runtime (app.js only), zero React/BlockNote/shaders.
  const heroResult = await build({
    absWorkingDir: ROOT,
    entryPoints: ["site/app.js"],
    outfile: ".site/app.js",
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    external: ["./track.js"],
    metafile: true,
  })

  // Pass 2: Lazy-loaded interactive playground + full-screen /demo/ route with shared chunks.
  const appResult = await build({
    absWorkingDir: ROOT,
    entryPoints: ["site/playground.tsx", "site/demo/demo-app.tsx"],
    outdir: ".site",
    outbase: "site",
    bundle: true,
    minify: true,
    splitting: true,
    format: "esm",
    conditions: ["style"],
    jsx: "automatic",
    target: "es2022",
    chunkNames: "chunks/[name]-[hash]",
    assetNames: "assets/[name]-[hash]",
    loader: { ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file" },
    define: { "process.env.NODE_ENV": '"production"' },
    metafile: true,
  })

  for (const rel of STATIC_FILES) {
    if (!copyIfExists(rel)) {
      throw new Error(`Missing required site source file: site/${rel}`)
    }
  }
  for (const rel of OPTIONAL_STATIC_FILES) {
    copyIfExists(rel)
  }
  copyDirIfExists("fonts")
  copyDirIfExists("assets")

  // Ensure GitHub Pages serves static files without Jekyll processing.
  fs.writeFileSync(path.join(OUT_DIR, ".nojekyll"), "")

  // Print concise bundle summary.
  const allOutputs = {
    ...heroResult.metafile.outputs,
    ...appResult.metafile.outputs,
  }
  console.log("build-site -> .site/")
  for (const [file, info] of Object.entries(allOutputs).sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(`  ${file.padEnd(40)} ${formatKiB(info.bytes)}`)
  }

  const heroImports = heroResult.metafile.outputs[".site/app.js"]?.inputs || {}
  // esbuild lists re-exports even when tree shaking removes every byte
  // (e.g. @tiptap/pm/model in the headless format validator).
  const leaked = Object.keys(heroImports).filter(p =>
    heroImports[p].bytesInOutput !== 0 && /node_modules\/(react|@blocknote|@tiptap|@mantine|prosemirror-)/.test(p))
  if (leaked.length > 0) {
    throw new Error(`Hero bundle leaked heavy editor dependency: ${leaked.join(", ")}`)
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
