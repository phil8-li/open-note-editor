#!/usr/bin/env node
// npm run build; node scripts/bench-table-window.mjs [--rows 10000] [--windowing auto|off]
import assert from "node:assert/strict"
import os from "node:os"
import { parseArgs } from "node:util"
import { openHost } from "../test/browser/page.mjs"

const { values } = parseArgs({ options: {
  rows: { type: "string", default: "10000" }, windowing: { type: "string", default: "auto" },
} })
const count = Number(values.rows)
assert.ok(Number.isSafeInteger(count) && count >= 1000)
assert.ok(["auto", "off"].includes(values.windowing))
const report = (name, samples) => {
  samples.sort((a, b) => a - b)
  const at = q => samples[Math.ceil(samples.length * q) - 1].toFixed(1)
  console.log(`${name}: n=${samples.length}, median=${at(0.5)} ms, p95=${at(0.95)} ms`)
}

const page = await openHost(undefined, {}, 300_000)
try {
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true })
  const opened = await page.run(async (count, windowing) => {
    // Warm Chrome and the editor with a small table. Exclude fixture construction and the host delay.
    await host.mount({ initialBlocks: host.tableNote(100), windowing })
    host.unmount()
    const initialBlocks = host.tableNote(count), frame = () => new Promise(done => requestAnimationFrame(() => setTimeout(done)))
    const start = performance.now(), ready = host.mount({ initialBlocks, windowing })
    await frame(); await frame()
    const ms = performance.now() - start
    await ready
    const view = host.view()
    return { ms, browser: navigator.userAgent, rows: view.state.doc.nodeAt(2).childCount, mounted: view.dom.querySelectorAll("tr:has(td)").length }
  }, count, values.windowing)
  console.log(process.version, os.cpus()[0].model, values.windowing, opened)
  assert.equal(opened.rows, count)
  const frames = await page.run(async () => {
    const samples = [], frame = () => new Promise(done => requestAnimationFrame(done))
    let previous = await frame()
    for (let i = -5; i < 100; i++) {
      scrollBy(0, 240)
      const now = await frame()
      if (i >= 0) samples.push(now - previous)
      previous = now
    }
    if (scrollY < 20000) throw new Error("The table did not scroll")
    return samples
  })
  report("Scroll frame", frames)
  const row = Math.floor(count / 2), letters = []
  await page.run(async row => { host.tableSelection(row); await host.pause(500) }, row)
  for (let i = -5; i < 40; i++) {
    await page.run(() => {
      host.painted = new Promise(done => addEventListener("keydown", () => {
        const start = performance.now()
        requestAnimationFrame(() => setTimeout(() => done(performance.now() - start)))
      }, { capture: true, once: true }))
    })
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a" })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a" })
    const ms = await page.run(() => host.painted)
    if (i >= 0) letters.push(ms)
  }
  assert.equal(await page.run(row => host.view().state.doc.nodeAt(2).child(row).firstChild.textContent, row), "a".repeat(45) + `Row ${row}`)
  assert.deepEqual(await page.run(() => host.errors), [])
  report("Key to screen", letters)
} finally { await page.close() }
