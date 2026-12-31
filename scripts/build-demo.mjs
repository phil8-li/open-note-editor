import { build } from "esbuild"
import { copyFile, rm } from "node:fs/promises"
import { demoDependencies } from "./demo-dependencies.mjs"
import { demoStyles } from "./demo-styles.mjs"

await rm(".demo/chunks", { recursive: true, force: true })

await build({
  // Phone chrome (`mobile-shell.js`, loaded by demo.js on phone postures only) and the hardware
  // studio are their own entries: neither adds a byte to the desktop initial import graph.
  entryPoints: ["examples/demo.tsx", "examples/mobile/mobile-shell.tsx", "examples/mobile-studio.ts", "examples/library.tsx", "examples/motion-lab.tsx"],
  outdir: ".demo",
  entryNames: "[name]",
  chunkNames: "chunks/[name]-[hash]",
  splitting: true,
  minify: true,
  plugins: [demoDependencies, demoStyles],
  bundle: true,
  format: "esm",
  conditions: ["style"],
  jsx: "automatic",
  target: "es2022",
  loader: { ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file" },
  define: { "process.env.NODE_ENV": '"production"' },
})
await copyFile("examples/index.html", ".demo/index.html")
await copyFile("examples/mobile-studio.html", ".demo/mobile-studio.html")
await copyFile("examples/library.html", ".demo/library.html")
await copyFile("examples/motion-lab.html", ".demo/motion-lab.html")
