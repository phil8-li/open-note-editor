#!/usr/bin/env node
// node --expose-gc scripts/bench-sync.mjs
import assert from "node:assert/strict"
import { cpus } from "node:os"
import { closeHistory, history } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { nextNoteBatch, noteSyncPlugin, receiveNoteBatches, unsentNoteSteps } from "../dist/sync.js"
import { block, noteOf } from "../test/sync-rounds.mjs"

const count = 100_000
const doc = noteOf(Array.from({ length: count }, (_, i) =>
  block(`p${i}`, `Paragraph ${i} describes a walk along the shore in calm weather.`.padEnd(65, "."))))

function position(doc, index) {
  let pos = 1
  for (let i = 0; i < index; i++) pos += doc.firstChild.child(i).nodeSize
  return pos
}

function peer(clientId, edits, shift, prefix, expected) {
  let state = EditorState.create({ doc, plugins: [history(), noteSyncPlugin({ clientId, version: 0 })] })
  for (let i = 0; i < edits; i++) {
    const index = Math.floor((i + 0.5) * count / edits) + shift, word = `${prefix}${i} `
    const text = doc.firstChild.child(index).textContent
    expected.set(index, text.slice(0, 10) + word + text.slice(10))
    state = state.apply(closeHistory(state.tr.insertText(word, position(state.doc, index) + 12)))
  }
  return state
}

const rebase = [], apply = [], letter = []
for (let series = 0; series < 2; series++) for (let run = 0; run < 23; run++) {
  const shift = run * 7 - 150, expected = new Map()
  const local = peer("local", 200, shift, `mine${run}n`, expected)
  const batch = nextNoteBatch(peer("remote", 50, shift + 3, `theirs${run}n`, expected))
  globalThis.gc?.()
  const start = performance.now()
  const { transaction, conflicts } = receiveNoteBatches(local, [batch])
  const received = performance.now()
  const merged = local.apply(transaction)
  const applied = performance.now()
  const typed = merged.apply(merged.tr.insertText("x", position(merged.doc, count / 2) + 4))
  const end = performance.now()
  if (run >= 3) {
    rebase.push(received - start)
    apply.push(applied - start)
    letter.push(end - applied)
  }
  assert.deepEqual(conflicts, [])
  assert.equal(unsentNoteSteps(merged).length, 200)
  assert.equal(expected.size, 250)
  for (const [index, text] of expected) assert.equal(merged.doc.firstChild.child(index).textContent, text)
  assert.equal(typed.doc.content.size, merged.doc.content.size + 1)
}
console.log(process.version, cpus()[0].model, count, "paragraphs, 200 local inserts, 50 remote inserts")
for (const [name, samples] of Object.entries({ rebase, rebaseAndApply: apply, firstLetter: letter })) {
  samples.sort((a, b) => a - b)
  const n = samples.length, median = (samples[n / 2 - 1] + samples[n / 2]) / 2
  console.log(`${name}: n=${n}, median=${median.toFixed(2)} ms, p95=${samples[Math.ceil(n * 0.95) - 1].toFixed(2)} ms`)
}
