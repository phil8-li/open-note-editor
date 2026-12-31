import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { build } from "esbuild"
import postcss from "postcss"
import tailwind from "@tailwindcss/postcss"
import { demoStyles } from "../scripts/demo-styles.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))

test("demo styles keep editor, file panel and menu styles without unrelated widgets", async () => {
  const result = await build({
    stdin: {
      contents: '@import "@phil8-li/open-design-system/compiled-tailwind.css"; @import "@blocknote/mantine/style.css";',
      resolveDir: root, loader: "css",
    },
    conditions: ["style"], plugins: [demoStyles], bundle: true, write: false, metafile: true,
  })
  const css = result.outputFiles[0].text
  for (const fragment of [".bn-editor", ".bn-mantine", ".bn-panel", ".surface_motion_menu", ".surface_motion_tooltip",
    ".inline-flex", ".corner-round", "--radius-md:", "--font-mono:"]) {
    assert.ok(css.includes(fragment), `missing demo CSS: ${fragment}`)
  }
  assert.doesNotMatch(css, /@import\s|data-workspace-theme/)
  assert.doesNotMatch(css, /\.(?:\\!)?container\s*\{/, "local variable names must not generate viewport breakpoints")
  const inputs = Object.keys(result.metafile.inputs)
  const hasWidget = name => inputs.some(path => path.endsWith(`@mantine/core/styles/${name}.css`))
  for (const name of ["Input", "Tabs", "Menu", "Tooltip"]) assert.ok(hasWidget(name), name)
  assert.ok(!hasWidget("Accordion"))
})

test("the packed stylesheet survives Tailwind before the host resolves BlockNote imports", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "open-note-css-"))
  try {
    const [pack] = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", temporary], { cwd: root, encoding: "utf8" }))
    execFileSync("tar", ["-xzf", join(temporary, pack.filename), "-C", temporary])
    // Give the packed copy the same locked dependency installation as its host.
    await symlink(join(root, "node_modules"), join(temporary, "node_modules"), "dir")
    const packageRoot = join(temporary, "package")
    const metadata = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"))
    const cssPath = join(packageRoot, metadata.exports["./style.css"])
    const css = await readFile(cssPath, "utf8")
    assert.equal(css, await readFile(join(root, "src/editor.css"), "utf8"))
    const process = async (value, from = cssPath) => (await postcss([tailwind({ base: root, optimize: false })]).process(value, { from })).css
    const bundle = async contents => (await build({
      stdin: { contents, loader: "css", resolveDir: dirname(cssPath) },
      nodePaths: [join(root, "node_modules")],
      conditions: ["style"], bundle: true, write: false, logLevel: "silent",
    })).outputFiles[0].text

    // The old form makes Tailwind hoist BlockNote's relative URL imports into
    // this package. Its sibling CSS files do not exist here, so hosts fail.
    const oldForm = css.replace('@import url("@blocknote/mantine/style.css");', '@import "@blocknote/mantine/style.css";')
    assert.notEqual(oldForm, css)
    const broken = await process(oldForm, join(dirname(cssPath), "broken-editor.css"))
    assert.match(broken, /@import url\(["']\.\/mantineStyles\.css["']\)/)
    await assert.rejects(bundle(broken), /Could not resolve ["']\.\/mantineStyles\.css["']/)

    const processed = await process(css)
    assert.match(processed, /@import url\(["']@blocknote\/mantine\/style\.css["']\)/)
    const compiled = await bundle(processed)
    assert.doesNotMatch(compiled, /@import\s/)
    for (const selector of [
      ".bn-mantine", ".bn-editor", ".one-editor", ".one-note .bn-editor",
      ".one-sw-layer", ".one-sw-gl", ".one-sw-line", ".one-sw-word",
      ".one-gem-layer", ".one-gem-source-glyph", ".one-gem-content-bar",
      ".one-ink-layer",
      ".one-bp-layer", ".one-bp-wire", ".one-bp-glyph-text",
      ".one-block-format-pill", ".one-format-pills", ".one-toolbar-sep", ".one-selection-format-btn",
    ]) {
      assert.ok(compiled.includes(selector), `Missing stylesheet family: ${selector}`)
    }
    const toolbar = await readFile(join(packageRoot, metadata.exports["./toolbar.css"]), "utf8")
    assert.equal(toolbar, await readFile(join(root, "src/toolbar.css"), "utf8"))
    assert.match(toolbar, /--_tb-radius: var\(--radius-3xl, 22px\)/)
    assert.match(toolbar, /--_tb-inner: calc\(var\(--_tb-radius\) - var\(--_tb-pad\) - 1px\)/)
    assert.match(toolbar, /--_tb-field-radius: min\(var\(--_tb-inner\), var\(--one-menu-row, 32px\) \/ 2\)/)
    assert.doesNotMatch(toolbar, /border-radius:\s*\d/)
    const standalone = await bundle(toolbar)
    assert.doesNotMatch(standalone, /@import\s|\.one-editor\b/)
    for (const selector of [".one-selection-bar", ".one-turn-into-menu", ".one-color-popover", ".bn-form-popover", ".one-tooltip"]) {
      assert.ok(standalone.includes(selector), selector)
    }
    assert.equal(compiled.split(".one-selection-bar .one-toolbar-sep {").length, 2, "one copy in the full editor")
    // Transitions are content-only: no container-level aura or wave layer rules survive the build.
    assert.doesNotMatch(compiled, /\.one-editor\s*>\s*\.one-(?:siri-aura|waves-layer)/)
    assert.doesNotMatch(compiled, /\.one-siri-aura|\.one-waves-fallback-(?:rim|band)/)
    // The Siri Wave stylesheet ships verbatim behind its own export.
    assert.equal(
      await readFile(join(packageRoot, metadata.exports["./siri-wave.css"]), "utf8"),
      await readFile(join(root, "src/siri-wave-transition.css"), "utf8"),
    )
    const withoutComments = value => {
      const parsed = postcss.parse(value)
      parsed.walkComments(comment => comment.remove())
      return parsed.toString().trim()
    }
    assert.equal(withoutComments(compiled), withoutComments(await bundle(css)))
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

test("the library ships its own stylesheet, consumes tokens and does not import a palette", async () => {
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"))
  assert.equal(manifest.exports["./library.css"], "./src/library.css")
  const css = await readFile(join(root, "src/library.css"), "utf8")
  assert.doesNotMatch(css, /@import\b|#[a-f\d]{3,8}\b/i)
  for (const rule of ["var(--corner-smoothing-shape)", "var(--elev-2)", "var(--ring)", "@supports (corner-shape: squircle)", ".5432", "forced-colors: active", "prefers-reduced-motion: reduce"]) assert.ok(css.includes(rule), rule)
  assert.doesNotThrow(() => postcss.parse(css))
})
