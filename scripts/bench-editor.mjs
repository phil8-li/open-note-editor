#!/usr/bin/env node
/**
 * Time of the mounted NoteEditor in headless Chrome: open a note, type a letter, press Enter.
 * It prints a table, and with --out it writes the environment and every sample as JSON.
 *
 *   node scripts/bench-editor.mjs [--blocks 50,10000,100000] [--opens 5] [--keys 60] [--windowing auto|off] [--out <file>]
 *
 * CHROME_BIN sets the path of Chrome. Run `npm run build` first after a change in src/.
 */
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import os from "node:os"
import { parseArgs } from "node:util"
import { openHost } from "../test/browser/page.mjs"

const { values } = parseArgs({ options: {
  blocks: { type: "string", default: "50,10000,100000" }, opens: { type: "string", default: "5" }, keys: { type: "string", default: "60" },
  windowing: { type: "string", default: "auto" }, out: { type: "string" },
} })
const git = (...args) => { try { return execFileSync("git", args, { encoding: "utf8" }).trim() } catch { return null } }
const at = (samples, q) => samples.toSorted((a, b) => a - b)[Math.min(samples.length - 1, Math.ceil(q * samples.length) - 1)]
const page = await openHost(), results = []

/** In the page: 1% tables, 5% code, 10% short items, 5% quotes, and paragraphs. */
const prepare = () => {
  const prose = "Typography quietly determines whether a long note feels effortless or exhausting to read. Balanced line breaking keeps the rhythm of neighbouring lines."
  const code = Array.from({ length: 16 }, (_, i) => `export const line_${i} = ${i}`).join("\n")
  host.mixed = count => Array.from({ length: count }, (_, i) => {
    const id = `b${i}`
    if (i % 100 === 0) return { id, type: "table", content: { type: "tableContent", rows: Array.from({ length: 6 }, (_, r) => ({ cells: Array.from({ length: 5 }, (_, c) => `R${r}C${c}`) })) } }
    if (i % 20 === 1) return { id, type: "codeBlock", props: { language: "typescript" }, content: code }
    if (i % 10 === 2) return { id, type: i % 30 === 2 ? "heading" : "bulletListItem", content: `Item ${i}` }
    if (i % 20 === 3) return { id, type: "quote", content: `Review note ${i}` }
    return { id, type: "paragraph", content: `${prose} (#${i})` }
  })
  /** From the start of the next key to the end of the frame that shows it. */
  host.nextKey = () => new Promise(done => addEventListener("keydown", () => {
    const start = performance.now()
    requestAnimationFrame(() => setTimeout(() => done(performance.now() - start)))
  }, { capture: true, once: true }))
  host.open = async (count, windowing) => {
    host.unmount(); await host.pause(50)
    const blocks = host.mixed(count), frame = () => new Promise(done => requestAnimationFrame(() => setTimeout(done))), start = performance.now()
    host.mount({ initialBlocks: blocks, windowing })
    await frame(); await frame()
    return performance.now() - start
  }
}
const key = async (name, extra) => {
  await page.run(() => { host.key = host.nextKey() })
  const time = page.send("Runtime.evaluate", { expression: "host.key", awaitPromise: true, returnByValue: true }).then(({ result }) => result.value)
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, ...extra })
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: name })
  return time
}
const row = (name, blocks, samples) => {
  results.push({ name, blocks, unit: "ms", n: samples.length, median: at(samples, 0.5), p95: samples.length < 20 ? null : at(samples, 0.95), max: Math.max(...samples), samples })
  const { median, p95, max } = results.at(-1), text = value => value === null ? "-" : value.toFixed(1)
  console.log(`${name.padEnd(8)}${String(blocks).padStart(8)} blocks  n ${String(samples.length).padStart(3)}  median ${text(median).padStart(8)}  p95 ${text(p95).padStart(8)}  max ${text(max).padStart(8)} ms`)
}

try {
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true })
  await page.run(prepare)
  for (const blocks of values.blocks.split(",").map(Number)) {
    const opens = [], letters = [], lines = []
    for (let i = 0; i <= Number(values.opens); i++) { const ms = await page.run((count, windowing) => host.open(count, windowing), blocks, values.windowing); if (i) opens.push(ms) }
    row("open", blocks, opens)
    // A paragraph in the middle of the note.
    await page.run(async id => { host.caret(id); await host.pause(500) }, `b${Math.floor(blocks / 20) * 10 + 5}`)
    for (let i = -5; i < Number(values.keys); i++) { const ms = await key("a", { text: "a" }); if (i >= 0) letters.push(ms) }
    row("type", blocks, letters)
    for (let i = -5; i < Number(values.keys); i++) { const ms = await key("Enter", { text: "\r", windowsVirtualKeyCode: 13 }); if (i >= 0) lines.push(ms) }
    row("Enter", blocks, lines)
  }
  const { userAgent } = await page.run(() => ({ userAgent: navigator.userAgent }))
  const env = { commit: git("rev-parse", "HEAD"), changed: Boolean(git("status", "--porcelain")), node: process.version, browser: userAgent, system: `${os.type()} ${os.release()}`, processor: os.cpus()[0].model, load: os.loadavg() }
  console.log(JSON.stringify(env))
  if (values.out) writeFileSync(values.out, `${JSON.stringify({ command: process.argv.slice(1).join(" "), env, warmup: "one open and 5 keys", results }, null, 2)}\n`)
} finally { await page.close() }
