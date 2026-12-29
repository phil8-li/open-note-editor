import { build } from "esbuild"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname } from "node:path"
import { glob, mkdir, rename, rm, writeFile } from "node:fs/promises"
import manifest from "../package.json" with { type: "json" }

// Emit one ESM file per source. Let esbuild resolve import syntax (including
// re-exports and dynamic imports) rather than rewriting arbitrary strings.
const { outputFiles } = await build({
  write: false,
  entryPoints: await Array.fromAsync(glob("src/**/*.{ts,tsx}", { exclude: ["**/*.d.ts"] })),
  outbase: "src",
  outdir: "dist",
  format: "esm",
  jsx: "automatic",
  target: "es2023",
  bundle: true,
  packages: "external",
  plugins: [{
    name: "relative-js-extensions",
    setup(build) {
      build.onResolve({ filter: /^\.\.?\// }, ({ path, kind }) => kind === "entry-point" ? undefined : ({
        path: path.replace(/\.tsx?$/, ".js"),
        external: true,
      }))
    },
  }],
})

// A docs sample or another test process can import dist during a rebuild.
// Publish complete modules so a reader never sees an empty export table.
for (const { path, contents } of outputFiles) {
  await mkdir(dirname(path), { recursive: true })
  const temp = path + "." + process.pid + ".tmp"
  try {
    await writeFile(temp, contents)
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}

// A surviving incremental cache can otherwise suppress emission after dist/
// was removed. Warm tests need no TypeScript process at all.
if (Object.values(manifest.exports).some(entry => entry.types && !existsSync(entry.types))) {
  await rm(".tsbuildinfo", { force: true })
  if (process.argv.includes("--ensure-types")) {
    execFileSync("tsc", ["--emitDeclarationOnly"], { stdio: "inherit" })
  }
}
