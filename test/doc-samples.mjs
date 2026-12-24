// The code blocks of the documentation, for the tests that run them.
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const root = fileURLToPath(new URL("../", import.meta.url))
export const read = file => readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
export const pages = [
  "README.md", "INTEGRATION.md", "AGENTS.md", "CONTRIBUTING.md", "CHANGELOG.md", "DESIGN.md", "server/README.md", "site/setup.md", "site/index.md",
  ...readdirSync(new URL("../docs", import.meta.url)).filter(file => file.endsWith(".md")).sort().map(file => `docs/${file}`),
]

/** Every fenced block of a page: its language, its text, and where it is. */
export const codeBlocks = page => [...page.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map(match => ({
  language: match[1], text: match[2], start: match.index, end: match.index + match[0].length,
}))

/** The page without its code blocks. */
export const prose = page => codeBlocks(page).reduceRight((text, { start, end }) => text.slice(0, start) + text.slice(end), page)

/** The first block of a page that contains `text`. */
export function sample(file, text) {
  const found = codeBlocks(read(file)).find(block => block.text.includes(text))
  if (!found) throw new Error(`${file} has no sample with ${text}`)
  return found.text
}
