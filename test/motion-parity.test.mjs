import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import * as S from "../dist/motion-spec.js"
import * as R from "../dist/motion-reference.js"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const VECTORS = JSON.parse(readFileSync(resolve(ROOT, "test/fixtures/motion-vectors.json"), "utf8"))
const TOL = 0.001

function near(actual, expected, label) {
  assert.ok(
    Math.abs(actual - expected) <= TOL,
    `${label}: expected ${expected} ± ${TOL}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  )
}

test("sync-motion-spec --check passes (Swift and Metal constants match src/motion-spec.ts)", () => {
  execFileSync(process.execPath, [resolve(ROOT, "scripts/sync-motion-spec.mjs"), "--check"], { stdio: "pipe" })
})

test("motion-spec constants stay within Section 3 and Section 4 limits", () => {
  assert.ok(S.INK_DURATION_MS <= 650, `INK_DURATION_MS=${S.INK_DURATION_MS}`)
  assert.ok(S.INK_REVERSE_DURATION_MS <= 650)
  assert.ok(S.INK_REDUCED_MOTION_MS <= 160)
  assert.ok(S.INK_PARTICLE_LIMIT <= 24)
  assert.ok(S.INK_HEADING_REACH <= 1.5)
  assert.ok(S.INK_BODY_REACH <= 1.5)
  assert.ok(S.INK_BEND <= 2)
  assert.ok(S.INK_STROKE <= 0.4)
  assert.ok(S.SIRI_WAVE_SPEC_DURATION_MS <= 1000)
  assert.ok(S.BLUEPRINT_SPEC_DURATION_MS <= 1000)
  assert.ok(S.GEMINI_SPEC_DURATION_MS <= 1000)
  assert.equal(S.MOTION_FIRST_FRAME_SKIP_MS, 250)
  assert.equal(S.MOTION_REDUCED_MOTION_MS, 160)
  assert.equal(S.MOTION_PRESS_RISE_MS, 140)
  assert.equal(S.MOTION_END_DIFF_LIMIT, 2)
  assert.equal(R.shouldSkipFirstFrame(249.9), false)
  assert.equal(R.shouldSkipFirstFrame(250), true)
  assert.equal(R.shouldSkipFirstFrame(320), true)
  assert.equal(R.shouldSkipFirstFrame(Number.NaN), true)
})

test("200+ seed noise and grain vectors match reference within 0.001", () => {
  assert.ok(VECTORS.seedCount >= 200, `seedCount=${VECTORS.seedCount}`)
  for (const sv of VECTORS.seedVectors) {
    const [ox, oy] = R.seedOffset(sv.seed)
    assert.equal(ox, sv.ox, `seed ${sv.seed} ox`)
    assert.equal(oy, sv.oy, `seed ${sv.seed} oy`)
    assert.equal(sv.samples.length, 12)
    for (const s of sv.samples) {
      near(R.motionGrain(s.px, s.py, ox, oy), s.grain, `grain seed=${sv.seed} pct=${s.pct}`)
      near(R.motionNoise(s.px, s.py, ox, oy), s.noise, `noise seed=${sv.seed} pct=${s.pct}`)
    }
  }
})

test("ink, siri-wave, spectrum, blueprint, and press calibration vectors match within 0.001", () => {
  for (const v of VECTORS.inkTiming) {
    const got = R.inkLineTiming(v.distance, v.width, v.heading, v.rtl)
    near(got.startMs, v.startMs, `ink start`)
    near(got.spanMs, v.spanMs, `ink span`)
    near(got.leadMs, v.leadMs, `ink lead`)
  }
  for (const v of VECTORS.inkPressure) {
    near(R.inkPressureGain(v.pressure), v.gain, `ink pressure ${v.pressure}`)
  }
  for (const v of VECTORS.inkGlide) {
    near(R.inkGlideProgress(v.elapsedMs), v.progress, `ink glide ${v.elapsedMs}`)
  }
  for (const v of VECTORS.siriWave) {
    const got = R.siriWaveUnitFrame(v.waveS, v.t, v.speed, v.gain, v.crestWidth)
    for (const key of ["front", "gate", "lens", "crest", "done", "cool", "morph", "dissolve", "emerge", "pushPx", "blurPx", "wake", "glow", "fringe"]) {
      near(got[key], v[key], `sw ${key} s=${v.waveS} t=${v.t} sp=${v.speed}`)
    }
  }
  for (const v of VECTORS.spectrum) {
    const got = R.siriWaveSpectrum(v.theme, v.phase)
    near(got[0], v.r, `spec ${v.theme} ${v.phase} r`)
    near(got[1], v.g, `spec ${v.theme} ${v.phase} g`)
    near(got[2], v.b, `spec ${v.theme} ${v.phase} b`)
  }
  for (const v of VECTORS.blueprint) {
    const got = R.blueprintLineState(v.t, v.normY, v.isPromotedHeading)
    for (const key of ["sourceOpacity", "reveal", "revealOpacity", "wireOpacity", "outlineOpacity", "tint"]) {
      near(got[key], v[key], `bp ${key} t=${v.t} y=${v.normY}`)
    }
  }
  let cal = R.createPressCalibration()
  for (const [i, v] of VECTORS.press.entries()) {
    near(R.combinePressSignal(cal, v.lengthSec, v.radiusPt ?? undefined, v.force ?? undefined), v.combined, `press[${i}] combined`)
    cal = R.updatePressCalibration(cal, v.lengthSec, v.radiusPt ?? undefined)
    near(cal.lengthMean, v.lengthMean, `press[${i}] lengthMean`)
    near(cal.lengthSpread, v.lengthSpread, `press[${i}] lengthSpread`)
    assert.equal(cal.lengthCount, v.lengthCount)
    near(cal.radiusMean, v.radiusMean, `press[${i}] radiusMean`)
    near(cal.radiusSpread, v.radiusSpread, `press[${i}] radiusSpread`)
    assert.equal(cal.radiusCount, v.radiusCount)
  }
  for (const v of VECTORS.pressRise) {
    near(R.pressRiseProgress(v.elapsedMs), v.progress, `pressRise ${v.elapsedMs}`)
  }
})
