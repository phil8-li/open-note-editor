import { build } from "esbuild"
import { copyFile } from "node:fs/promises"

await build({
  entryPoints: ["examples/demo.tsx"],
  outfile: ".demo/demo.js",
  bundle: true,
  format: "esm",
  conditions: ["style"],
  jsx: "automatic",
  target: "es2022",
  loader: { ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file" },
  define: { "process.env.NODE_ENV": '"production"' },
})
await copyFile("examples/index.html", ".demo/index.html")
