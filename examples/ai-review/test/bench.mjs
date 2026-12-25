/**
 * Metrics benchmark for AI Note Review (CONVENTIONS JSON format, scope: "reference-app").
 * Measures the real application (createReviewApp: app.accept, app.streamFrames, app.snapshotView).
 * Usage: node test/bench.mjs --out <file>
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import os from "node:os"
import { performance } from "node:perf_hooks"
import { createMemoryTransport } from "@phil8-li/open-resumable-chat-stream"
import { createReviewApp } from "../src/app.mjs"
import { createCounters, runSeededSchedule } from "./invariants.mjs"

const run = (cmd, args, cwd) => {
  try { return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch { return null }
}

function getEnv() {
  return {
    hardware: run("sysctl", ["-n", "machdep.cpu.brand_string"]),
    cores: os.cpus().length,
    memoryGB: Math.round(os.totalmem() / 2 ** 30),
    os: `macOS ${run("sw_vers", ["-productVersion"])} (${run("sw_vers", ["-buildVersion"])})`,
    node: process.version,
    v8: process.versions.v8,
    loadAverage: os.loadavg().map(v => Number(v.toFixed(2))),
    startedAt: new Date().toISOString(),
  }
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const n = sorted.length
  const rank = q => sorted[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))]
  const mid = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2
  const round = v => (v === null ? null : Number(v.toFixed(3)))
  return {
    samples: samples.map(v => Number(v.toFixed(3))),
    n,
    median: n ? round(mid) : null,
    p95: n >= 20 ? round(rank(0.95)) : null,
    p99: n >= 100 ? round(rank(0.99)) : null,
    max: n ? round(sorted[n - 1]) : null,
  }
}

function makeBlocks(n) {
  const arr = new Array(n)
  for (let i = 0; i < n; i++) arr[i] = { id: `b-${i}`, type: "paragraph", content: `Paragraph ${i} carries baseline release notes.` }
  return arr
}

function makeFrames(blockCount, count, stream = "bench-s", epoch = "bench-e") {
  const frames = []
  let seq = 0
  for (let i = 0; i < count; i++) {
    const idx = Math.floor(((i + 0.5) * blockCount) / count)
    frames.push({
      stream, sequence: ++seq, epoch,
      data: {
        type: "structured.delta", id: `h${i + 1}`,
        delta: {
          kind: "hunk", title: `Change ${i + 1}`, source: { id: `src-${i}`, title: "Benchmark" }, open: false,
          operation: { type: "replaceText", id: `b-${idx}`, from: 0, to: 9, expect: "Paragraph", text: "Section" },
        },
      },
    })
  }
  frames.push({ stream, sequence: ++seq, epoch, end: "completed", data: { type: "task", id: stream, phase: "completed" } })
  return frames
}

async function measureAppAccept(blockCount, rounds, warmup = 3) {
  const total = warmup + rounds
  const frames = makeFrames(blockCount, total, `acc-${blockCount}`, "e1")
  const app = await createReviewApp({ seed: 1, initialBlocks: makeBlocks(blockCount), stream: `acc-${blockCount}`, epoch: "e1" })
  const tx = createMemoryTransport({ frames, split: "fixed", chunkBytes: 4096, seed: 1, epoch: "e1" })
  await app.streamFrames((c, s) => tx.connect(c, s))
  await app.syncAll()

  const samples = []
  for (let r = 0; r < total; r++) {
    const t0 = performance.now()
    const res = await app.accept([`h${r + 1}`])
    const elapsed = performance.now() - t0
    if (res.accepted.length !== 1) throw new Error(`expected 1 accepted on round ${r}`)
    if (r >= warmup) samples.push(elapsed)
  }
  await app.close()
  return samples
}

async function measureAppStreamFrames(blockCount = 10_000, changes = 20) {
  const frames = []
  let seq = 0
  for (let i = 0; i < changes; i++) {
    const idx = Math.floor((i * blockCount) / changes)
    frames.push({
      stream: "bench-stream", sequence: ++seq, epoch: "bench-1",
      data: {
        type: "structured.delta", id: `h${i + 1}`,
        delta: {
          kind: "hunk", title: `Stream change ${i + 1}`, source: { id: `src-${i}`, title: "Benchmark" }, open: true,
          operation: { type: "replaceText", id: `b-${idx}`, from: 0, to: 9, expect: "Paragraph", text: "" },
        },
      },
    })
    for (const piece of ["Sec", "tion"]) {
      frames.push({ stream: "bench-stream", sequence: ++seq, epoch: "bench-1", data: { type: "text.delta", id: `h${i + 1}`, text: piece } })
    }
  }
  frames.push({ stream: "bench-stream", sequence: ++seq, epoch: "bench-1", end: "completed", data: { type: "task", id: "bench-stream", phase: "completed" } })

  const app = await createReviewApp({ seed: 1, initialBlocks: makeBlocks(blockCount), stream: "bench-stream", epoch: "bench-1" })
  const tx = createMemoryTransport({ frames, split: "fixed", chunkBytes: 256, seed: 1, epoch: "bench-1" })
  const frameSamples = [], snapSamples = []
  let tFrame = performance.now()
  await app.streamFrames((c, s) => tx.connect(c, s), {
    onFrame() {
      const now = performance.now()
      frameSamples.push(now - tFrame)
      const tSnap = performance.now()
      app.snapshotView()
      snapSamples.push(performance.now() - tSnap)
      tFrame = performance.now()
    },
  })
  await app.close()
  return { frameSamples, snapSamples }
}

let outFile = null
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === "--out" && process.argv[i + 1]) outFile = process.argv[++i]
}

// 1. Run 1,000 seeded invariant schedules for zero-error counts.
const counters = createCounters()
for (let i = 0; i < 1000; i++) await runSeededSchedule(1 + i, counters)

// 2. Measure real app.accept() latency at 100, 10,000, and 100,000 blocks.
const accept100 = await measureAppAccept(100, 30, 3)
const accept10k = await measureAppAccept(10_000, 30, 3)
const accept100k = await measureAppAccept(100_000, 20, 2)

// 3. Measure real app.streamFrames() per-frame (with save) + app.snapshotView() for 20 changes into 10,000 blocks.
const { frameSamples: stream10k, snapSamples: snapshot10k } = await measureAppStreamFrames(10_000, 20)

const cwd = process.cwd()
const result = {
  repo: "open-note-editor",
  suite: "ai-review",
  label: "after",
  commit: run("git", ["rev-parse", "HEAD"], cwd),
  dirty: Boolean(run("git", ["status", "--porcelain"], cwd)),
  command: "node test/bench.mjs",
  env: getEnv(),
  metrics: [
    {
      id: "review-lost-edits", title: "Lost user or peer edits across 1,000 seeded schedules",
      unit: "count", better: "lower", scope: "reference-app",
      input: "1,000 seeded schedules (seed=1..1000)", warmup: 0, ...stats([counters.lostEdits]), target: "== 0",
      notes: `${counters.inv3_no_lost_edits} checks, requestNew=${counters.requestNewCases}`,
    },
    {
      id: "review-unwanted-changes", title: "Refused or open changes leaked to doc, saved note, or wire",
      unit: "count", better: "lower", scope: "reference-app",
      input: "1,000 seeded schedules (seed=1..1000)", warmup: 0, ...stats([counters.unwantedChanges]), target: "== 0",
      notes: `${counters.inv1_unaccepted_absent} doc/storage/wire checks`,
    },
    {
      id: "review-preview-mismatch", title: "Subset acceptance order differing from engine previewNoteProposal",
      unit: "count", better: "lower", scope: "reference-app",
      input: "1,000 seeded schedules (seed=1..1000)", warmup: 0, ...stats([counters.previewMismatches]), target: "== 0",
      notes: `${counters.inv4_subset_order_matches_preview} subset-permutation checks`,
    },
    {
      id: "review-undo-mismatch", title: "Undo/redo failing to restore pre-accept state or keep later peer edits",
      unit: "count", better: "lower", scope: "reference-app",
      input: "1,000 seeded schedules (seed=1..1000)", warmup: 0, ...stats([counters.undoMismatches]), target: "== 0",
      notes: `${counters.inv5_undo_redo_keeps_peer} undo/redo + peer checks (cancel=${counters.cancelCases}, cancelStream=${counters.cancelStreamCases}, failed=${counters.failedCases}, eviction=${counters.evictionCases})`,
    },
    {
      id: "review-accept-ms-100", title: "app.accept() for 1 hunk in a 100-block note (apply + sync flush + review save)",
      unit: "ms", better: "lower", scope: "reference-app",
      input: "100 blocks, 1 replaceText hunk via createReviewApp", warmup: 3, ...stats(accept100), target: null,
      notes: "Full application accept path including NoteSync flush and review store write",
    },
    {
      id: "review-accept-ms-10000", title: "app.accept() for 1 hunk in a 10,000-block note (apply + sync flush + review save)",
      unit: "ms", better: "lower", scope: "reference-app",
      input: "10,000 blocks, 1 replaceText hunk via createReviewApp", warmup: 3, ...stats(accept10k), target: null,
      notes: "Full application accept path including NoteSync flush and review store write",
    },
    {
      id: "review-accept-ms-100000", title: "app.accept() for 1 hunk in a 100,000-block note (apply + sync flush + review save)",
      unit: "ms", better: "lower", scope: "reference-app",
      input: "100,000 blocks, 1 replaceText hunk via createReviewApp", warmup: 2, ...stats(accept100k), target: null,
      notes: "Full application accept path including NoteSync flush and review store write",
    },
    {
      id: "review-stream-frame-ms", title: "app.streamFrames() per frame with durable save (20 changes into 10,000-block note)",
      unit: "ms", better: "lower", scope: "reference-app",
      input: "10,000 blocks, 20 streamed hunks (61 frames total) via createReviewApp", warmup: 0, ...stats(stream10k), target: null,
      notes: "Includes NDJSON decode, extendNoteProposal/appendNoteProposalText, and saveReview per frame",
    },
    {
      id: "review-snapshot-ms-10000", title: "app.snapshotView() per frame (20 changes into 10,000-block note)",
      unit: "ms", better: "lower", scope: "reference-app",
      input: "10,000 blocks, 20 streamed hunks (61 refreshes) via createReviewApp", warmup: 0, ...stats(snapshot10k), target: null,
      notes: "Full page-refresh snapshot including conflict check, previewNoteProposal, and hunk diffs",
    },
  ],
}

if (outFile) {
  const full = resolve(outFile)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, JSON.stringify(result, null, 2) + "\n")
  console.log("Wrote metrics to", full)
}
for (const m of result.metrics) {
  console.log(`${m.id}: median=${m.median} p95=${m.p95} max=${m.max} ${m.unit} (n=${m.n})`)
}
