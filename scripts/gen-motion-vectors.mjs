#!/usr/bin/env node
/**
 * Generates `test/fixtures/motion-vectors.json` from `dist/motion-reference.js` / `src/motion-reference.ts`.
 * Contains >= 200 seeds × 12 timestamps × positions for cross-platform TypeScript ↔ Swift parity
 * tests (tolerance <= 0.001).
 */

import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import * as S from "../src/motion-spec.ts"
import * as R from "../src/motion-reference.ts"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = resolve(ROOT, "test/fixtures/motion-vectors.json")

const PERCENTS = [0, 4, 8, 16, 25, 33, 42, 50, 62, 75, 88, 100]
const SEEDS = [
  ...Array.from({ length: 200 }, (_, i) => i),
  1234,
  41628,
  90210,
  0x7fffffff,
  0x80000000,
  0xdeadbeef,
  0xffffffff,
]

const round6 = v => Math.round(v * 1e6) / 1e6

// Compact 207-seed × 12-timestamp parity matrix:
// Each seed verifies seedOffset + grain + noise at 12 distinct (x, y) coordinates driven by the 12 timestamps.
const seedVectors = SEEDS.map((seed, si) => {
  const [ox, oy] = R.seedOffset(seed)
  const samples = PERCENTS.map((pct, ti) => {
    const px = round6((si * 3.17 - 42.5) + ti * 19.3 + pct * 0.71)
    const py = round6((si * 1.91 - 18.25) + ti * 11.7 + pct * 0.43)
    return {
      pct,
      px,
      py,
      grain: round6(R.motionGrain(px, py, ox, oy)),
      noise: round6(R.motionNoise(px, py, ox, oy)),
    }
  })
  return { seed, ox, oy, samples }
})

// Ink line timing (distances × heading/body × LTR/RTL) + pressure gain.
const inkTiming = []
for (const distance of [0, 0.15, 0.35, 0.5, 0.72, 1.0]) {
  for (const width of [32, 140, 320, 680]) {
    for (const heading of [false, true]) {
      for (const rtl of [false, true]) {
        const res = R.inkLineTiming(distance, width, heading, rtl)
        inkTiming.push({
          distance, width, heading, rtl,
          startMs: round6(res.startMs),
          spanMs: round6(res.spanMs),
          leadMs: round6(res.leadMs),
        })
      }
    }
  }
}

const inkPressure = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1.0].map(p => ({
  pressure: p,
  gain: round6(R.inkPressureGain(p)),
}))

const inkGlide = [0, 16, 40, 80, 100, 140, 180, 200, 300].map(ms => ({
  elapsedMs: ms,
  progress: round6(R.inkGlideProgress(ms)),
}))

// Siri Wave unit frames across waveS × 12 timestamps × speed.
const siriWave = []
for (const waveS of [0, 0.25, 0.5, 0.75, 1.0]) {
  for (const pct of PERCENTS) {
    const t = pct / 100
    for (const speed of [0.94, 1.0, 1.06]) {
      const f = R.siriWaveUnitFrame(waveS, t, speed, 1.05, S.SIRI_WAVE_CREST_WIDTH)
      siriWave.push({
        waveS, t, speed, gain: 1.05, crestWidth: S.SIRI_WAVE_CREST_WIDTH,
        front: round6(f.front),
        gate: round6(f.gate),
        lens: round6(f.lens),
        crest: round6(f.crest),
        done: round6(f.done),
        cool: round6(f.cool),
        morph: round6(f.morph),
        dissolve: round6(f.dissolve),
        emerge: round6(f.emerge),
        pushPx: round6(f.pushPx),
        blurPx: round6(f.blurPx),
        wake: round6(f.wake),
        glow: round6(f.glow),
        fringe: round6(f.fringe),
      })
    }
  }
}

// OKLab spectrum samples (light & dark).
const spectrum = []
for (const theme of ["light", "dark"]) {
  for (let i = 0; i < 16; i++) {
    const phase = round6(-0.2 + i * 0.13)
    const rgb = R.siriWaveSpectrum(theme, phase)
    spectrum.push({ theme, phase, r: round6(rgb[0]), g: round6(rgb[1]), b: round6(rgb[2]) })
  }
}

// Blueprint line state across normY × 12 timestamps × promoted heading.
const blueprint = []
for (const normY of [0, 0.25, 0.5, 0.75, 1.0]) {
  for (const pct of PERCENTS) {
    const t = pct / 100
    for (const isPromotedHeading of [false, true]) {
      const st = R.blueprintLineState(t, normY, isPromotedHeading)
      blueprint.push({
        t, normY, isPromotedHeading,
        sourceOpacity: round6(st.sourceOpacity),
        reveal: round6(st.reveal),
        revealOpacity: round6(st.revealOpacity),
        wireOpacity: round6(st.wireOpacity),
        outlineOpacity: round6(st.outlineOpacity),
        tint: round6(st.tint),
      })
    }
  }
}

// Press calibration sequence (clean taps + ignored bounce 0.01s + ignored hold 1.2s).
let cal = R.createPressCalibration()
const pressSequence = [
  { lengthSec: 0.01, radiusPt: 20, force: null }, // bounce: ignored for update
  { lengthSec: 0.09, radiusPt: 22, force: 0.2 },
  { lengthSec: 0.14, radiusPt: 30, force: 0.6 },
  { lengthSec: 0.11, radiusPt: null, force: 0.4 },
  { lengthSec: 0.22, radiusPt: 35, force: null },
  { lengthSec: 1.20, radiusPt: 40, force: 0.9 },  // hold: ignored for update
  { lengthSec: 0.08, radiusPt: 18, force: 0.1 },
  { lengthSec: 0.16, radiusPt: null, force: null },
]
const press = pressSequence.map(step => {
  const combined = R.combinePressSignal(
    cal,
    step.lengthSec,
    step.radiusPt ?? undefined,
    step.force ?? undefined,
  )
  cal = R.updatePressCalibration(cal, step.lengthSec, step.radiusPt ?? undefined)
  return {
    ...step,
    combined: round6(combined),
    lengthMean: round6(cal.lengthMean),
    lengthSpread: round6(cal.lengthSpread),
    lengthCount: cal.lengthCount,
    radiusMean: round6(cal.radiusMean),
    radiusSpread: round6(cal.radiusSpread),
    radiusCount: cal.radiusCount,
  }
})

// Press rise curve (140 ms).
const pressRise = [0, 20, 50, 70, 100, 140, 200].map(ms => ({
  elapsedMs: ms,
  progress: round6(R.pressRiseProgress(ms)),
}))

const payload = {
  version: 1,
  tolerance: 0.001,
  percents: PERCENTS,
  seedCount: SEEDS.length,
  seedVectors,
  inkTiming,
  inkPressure,
  inkGlide,
  siriWave,
  spectrum,
  blueprint,
  press,
  pressRise,
}

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify(payload))
console.log(`[gen-motion-vectors] wrote ${OUT} (${SEEDS.length} seeds × ${PERCENTS.length} timestamps, ${(JSON.stringify(payload).length / 1024).toFixed(1)} KB)`)
