import { compile, optimize } from "@tailwindcss/node"
import { Scanner } from "@tailwindcss/oxide"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import postcss from "postcss"

const require = createRequire(import.meta.url)
const design = dirname(require.resolve("@phil8-li/open-design-system/package.json"))

async function designStyles() {
  // Use the very same theme, palette, dark overrides and base layer as the
  // compiled Tailwind entry. The standalone CSS kit has different body metrics.
  const sheet = postcss.parse(await readFile(join(design, "src/app/tailwind.css"), "utf8"))
  sheet.each(node => {
    if (["theme", "utility", "custom-variant", "layer"].includes(node.name)) return
    if (["html", ":root", ".dark", "*", "[data-scrolling]"].includes(node.selector)) return
    // Keep scrollbar gutters in scrollable menus, including reduced motion.
    if (node.selector?.includes("::-webkit-scrollbar") || node.first?.selector === "::-webkit-scrollbar-thumb") return
    node.remove()
  })
  const ink = await readFile(join(design, "src/components/ui/icon-button-ink.css"), "utf8")
  // Pick up the compiled CSS-module names used by the tooltip and dropdown.
  const react = postcss.parse(await readFile(require.resolve("@phil8-li/open-design-system/react.css"), "utf8"))
  const motion = react.nodes.filter(node => node.toString().includes("surface_motion_"))
  const compiler = await compile([
    '@import "tailwindcss" source(none);', ink, sheet, ...motion,
  ].join("\n"), {
    // Tailwind may be nested under @tailwindcss/node rather than hoisted.
    base: dirname(require.resolve("@tailwindcss/node")),
    onDependency() {},
  })
  const scanner = new Scanner({ sources: [
    { base: process.cwd(), pattern: "{src,examples}/**/*.{tsx,html,css}", negated: false },
    // The mobile shell, studio and glass layer use their own class names, never Tailwind utilities.
    { base: process.cwd(), pattern: "examples/{mobile/**/*,mobile-studio.*}", negated: true },
    { base: process.cwd(), pattern: "src/mobile-*", negated: true },
    { base: design, pattern: "src/components/ui/{button,tooltip,dropdown-menu}.tsx", negated: false },
    { base: design, pattern: "src/lib/{surface-radius,icon-tokens}.ts", negated: false },
  ] })
  // The scanner also sees local variables named `container` and `!container`.
  // Neither is a class here. Both generate viewport breakpoints that invalidate
  // the entire page on desktop resizes, including the editor's text decorations.
  const candidates = scanner.scan().filter(name => name !== "container" && name !== "!container")
  return optimize(compiler.build(candidates)).code
}

// Keep the upstream import order, scoped .bn-mantine baseline and BlockNote's
// own React/component styles. Only the demo knows which Mantine widgets it uses.
const widgets = new Set([
  "ActionIcon", "Button", "CloseButton", "Group", "InlineInput", "Input", "Loader",
  "Menu", "Paper", "Popover", "ScrollArea", "Stack", "Tabs", "Text", "Tooltip",
  "UnstyledButton", "VisuallyHidden",
])

export const demoStyles = {
  name: "demo-styles",
  setup(build) {
    build.onLoad({ filter: /[/\\]tailwind\.css$/ }, async ({ path }) => {
      if (path !== require.resolve("@phil8-li/open-design-system/compiled-tailwind.css")) return
      return { contents: await designStyles(), loader: "css" }
    })
    build.onLoad({ filter: /[/\\]mantineStyles\.css$/ }, async ({ path }) => {
      const resolveDir = dirname(require.resolve("@blocknote/mantine/style.css"))
      if (path !== join(resolveDir, "mantineStyles.css")) return
      const sheet = postcss.parse(await readFile(path, "utf8"))
      sheet.walkAtRules("import", rule => {
        const name = rule.params.match(/@mantine\/core\/styles\/(\w+)\.css/)?.[1]
        if (name && !widgets.has(name)) rule.remove()
      })
      return { contents: sheet.toString(), loader: "css", resolveDir }
    })
  },
}
