import { build } from "esbuild"
import { copyFile, rm } from "node:fs/promises"
import { demoDependencies } from "./demo-dependencies.mjs"
import { demoStyles } from "./demo-styles.mjs"

await rm(".demo/chunks", { recursive: true, force: true })

await build({
  entryPoints: ["examples/demo.tsx"],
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
