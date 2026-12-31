#!/usr/bin/env node
/**
 * Cross-platform picture comparison test (Section 7):
 * Feeds identical synthetic raw + formatted text RGBA pictures (no font-engine variance) at
 * 12 fixed times × light/dark × 2×/3× scale into both TypeScript (`src/motion-reference.ts`)
 * and Swift (`NotesCore.NoteMotionShaderReference`), verifying max channel diff <= 2/255.
 *
 * Usage:
 *   node scripts/motion-picture-parity.mjs [--out <dir>] [--styles ink,siri-wave,blueprint]
 */

import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import * as S from "../src/motion-spec.ts"
import * as R from "../src/motion-reference.ts"
import { diffImages, encodePng } from "./motion-png.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const PERCENTS = [0, 4, 8, 16, 25, 33, 42, 50, 62, 75, 88, 100]
const THEMES = ["light", "dark"]
const SCALES = [2, 3]
const LIMIT = S.MOTION_END_DIFF_LIMIT // 2/255
const SEED = 1234

// Deterministic synthetic anti-aliased "text" bitmap in premultiplied RGBA (zero font variance).
function makeSyntheticGlyphs(logicalW, logicalH, scale, theme, formatted) {
  const width = logicalW * scale
  const height = logicalH * scale
  const data = new Uint8Array(width * height * 4)
  const ink = theme === "dark" ? [250, 250, 250] : [12, 16, 20]

  const blend = (ix, iy, alpha) => {
    if (ix < 0 || iy < 0 || ix >= width || iy >= height || alpha <= 0) return
    const idx = (iy * width + ix) * 4
    const prev = data[idx + 3] / 255
    const next = Math.min(1, Math.max(prev, alpha))
    data[idx] = Math.round(ink[0] * next)
    data[idx + 1] = Math.round(ink[1] * next)
    data[idx + 2] = Math.round(ink[2] * next)
    data[idx + 3] = Math.round(next * 255)
  }

  const drawStroke = (x0, y0, x1, y1, radius) => {
    const pad = radius + 1
    const ix0 = Math.max(0, Math.floor((Math.min(x0, x1) - pad) * scale))
    const iy0 = Math.max(0, Math.floor((Math.min(y0, y1) - pad) * scale))
    const ix1 = Math.min(width - 1, Math.ceil((Math.max(x0, x1) + pad) * scale))
    const iy1 = Math.min(height - 1, Math.ceil((Math.max(y0, y1) + pad) * scale))
    const dx = x1 - x0, dy = y1 - y0
    const len2 = dx * dx + dy * dy
    for (let iy = iy0; iy <= iy1; iy++) {
      const py = (iy + 0.5) / scale
      for (let ix = ix0; ix <= ix1; ix++) {
        const px = (ix + 0.5) / scale
        const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / len2)) : 0
        const dist = Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t))
        const a = 1 - R.smoothstep(radius - 0.55, radius + 0.55, dist)
        if (a > 0.002) blend(ix, iy, a)
      }
    }
  }

  const drawFakeWord = (x, y, glyphs, h, weight) => {
    for (let g = 0; g < glyphs; g++) {
      const gx = x + g * (h * 0.62)
      const gw = h * 0.44
      const kind = (g * 7 + Math.round(x)) % 4
      if (kind === 0) {
        drawStroke(gx, y, gx, y + h, weight)
        drawStroke(gx + gw, y, gx + gw, y + h, weight)
        drawStroke(gx, y + h * 0.5, gx + gw, y + h * 0.5, weight)
      } else if (kind === 1) {
        drawStroke(gx, y, gx + gw, y, weight)
        drawStroke(gx, y + h, gx + gw, y + h, weight)
        drawStroke(gx, y, gx, y + h, weight)
        drawStroke(gx + gw, y, gx + gw, y + h, weight)
      } else if (kind === 2) {
        drawStroke(gx, y + h, gx + gw * 0.5, y, weight)
        drawStroke(gx + gw * 0.5, y, gx + gw, y + h, weight)
      } else {
        drawStroke(gx, y, gx + gw, y + h, weight)
        drawStroke(gx + gw, y, gx, y + h, weight)
      }
    }
  }

  // Line 1: heading (promoted: taller & bolder when formatted)
  drawFakeWord(8, formatted ? 8 : 10, 9, formatted ? 14 : 10, formatted ? 1.15 : 0.72)
  // Line 2: body paragraph (unchanged)
  drawFakeWord(8, 30, 12, 9.5, 0.72)
  // Line 3: bullet item (indented with circular bullet when formatted)
  if (formatted) drawStroke(12, 51, 12.01, 51, 2.0)
  drawFakeWord(formatted ? 20 : 8, 46, 10, 9.5, 0.72)

  return { width, height, data }
}

function parseArgs(argv) {
  const opts = { out: null, styles: ["ink", "siri-wave", "blueprint"] }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") opts.out = resolve(argv[++i])
    else if (argv[i] === "--styles") opts.styles = argv[++i].split(",").map(s => s.trim()).filter(Boolean)
  }
  return opts
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.out) mkdirSync(opts.out, { recursive: true })
  const workDir = mkdtempSync(join(tmpdir(), "motion-pic-parity-"))
  const logicalW = 128
  const logicalH = 68

  try {
    const inkLines = [
      { ...R.inkLineTiming(0.0, 80, true, false), bandX: 0, bandY: 0, bandW: logicalW, bandH: 26, destX: 8, destY: 8, destW: 80, destH: 14, amount: 1.0, bulletX: 0, bulletY: 0, hasBullet: false, holdMs: S.INK_HOLD_CHANGED_MS },
      { ...R.inkLineTiming(0.45, 76, false, false), bandX: 0, bandY: 26, bandW: logicalW, bandH: 16, destX: 8, destY: 30, destW: 76, destH: 10, amount: S.INK_PARAGRAPH, bulletX: 0, bulletY: 0, hasBullet: false, holdMs: S.INK_HOLD_SAME_MS },
      { ...R.inkLineTiming(0.9, 64, false, false), bandX: 0, bandY: 42, bandW: logicalW, bandH: 26, destX: 20, destY: 46, destW: 64, destH: 10, amount: S.INK_LIST, bulletX: 12, bulletY: 51, hasBullet: true, holdMs: S.INK_HOLD_CHANGED_MS },
    ]
    const bpLines = [
      { x: 8, y: 8, w: 80, h: 14, normY: 0.15, isPromotedHeading: true },
      { x: 8, y: 30, w: 76, h: 10, normY: 0.5, isPromotedHeading: false },
      { x: 20, y: 46, w: 64, h: 10, normY: 0.85, isPromotedHeading: false },
    ]

    const inputs = new Map()
    const jobs = []
    for (const scale of SCALES) {
      for (const theme of THEMES) {
        const before = makeSyntheticGlyphs(logicalW, logicalH, scale, theme, false)
        const after = makeSyntheticGlyphs(logicalW, logicalH, scale, theme, true)
        const bFile = `before-${theme}-${scale}x.rgba`
        const aFile = `after-${theme}-${scale}x.rgba`
        writeFileSync(join(workDir, bFile), before.data)
        writeFileSync(join(workDir, aFile), after.data)
        inputs.set(`${theme}-${scale}`, { before, after, bFile, aFile })
        const inkRGB = theme === "dark" ? [250 / 255, 250 / 255, 250 / 255] : [12 / 255, 16 / 255, 20 / 255]

        for (const style of opts.styles) {
          for (const pct of PERCENTS) {
            const id = `${style}-${theme}-${scale}x-p${String(pct).padStart(3, "0")}`
            const outFile = `swift-${id}.rgba`
            const t = pct / 100
            if (style === "ink") {
              jobs.push({ id, style, width: before.width, height: before.height, scale, theme, beforeFile: bFile, afterFile: aFile, outFile, timeMs: t * S.INK_DURATION_MS, seed: SEED, inkRGB, gain: 1.0, inkLines })
            } else if (style === "siri-wave") {
              jobs.push({ id, style, width: before.width, height: before.height, scale, theme, beforeFile: bFile, afterFile: aFile, outFile, t, originX: logicalW * 0.5, originY: -10, eMin: 12, eRange: 64, crestWidth: S.SIRI_WAVE_CREST_WIDTH, gain: 1.0, speed: 1.0 })
            } else if (style === "blueprint") {
              jobs.push({ id, style, width: before.width, height: before.height, scale, theme, beforeFile: bFile, afterFile: aFile, outFile, t, bpLines })
            }
          }
        }
      }
    }

    writeFileSync(join(workDir, "manifest.json"), JSON.stringify({ jobs }))

    // Run Swift reference renderer once for the entire batch.
    const env = { ...process.env, MOTION_PICTURE_DIR: workDir }
    if (!env.PATH?.includes(".local/share/swiftly/bin")) {
      const swiftBin = resolve(process.env.HOME || "", ".local/share/swiftly/bin")
      if (existsSync(swiftBin)) env.PATH = `${swiftBin}:${env.PATH}`
    }
    execFileSync("swift", ["test", "--filter", "testPictureParityIfConfigured"], { cwd: ROOT, env, stdio: "inherit" })

    const summary = {}
    let worstOverall = 0
    let failures = 0
    for (const job of jobs) {
      const { before, after } = inputs.get(`${job.theme}-${job.scale}`)
      let tsImg
      if (job.style === "ink") {
        tsImg = R.renderInkReference(before, after, {
          frameX: 0, frameY: 0, scale: job.scale, timeMs: job.timeMs, seed: job.seed,
          theme: job.theme, inkRgb: job.inkRGB, gain: job.gain, lines: job.inkLines,
        })
      } else if (job.style === "siri-wave") {
        tsImg = R.renderSiriWaveReference(before, after, {
          scale: job.scale, t: job.t, theme: job.theme, originX: job.originX, originY: job.originY,
          eMin: job.eMin, eRange: job.eRange, crestWidth: job.crestWidth, gain: job.gain, speed: job.speed,
        })
      } else {
        tsImg = R.renderBlueprintReference(before, after, {
          scale: job.scale, t: job.t, theme: job.theme, lines: job.bpLines,
        })
      }
      const swiftBytes = new Uint8Array(readFileSync(join(workDir, job.outFile)))
      const swiftImg = { width: job.width, height: job.height, data: swiftBytes }
      // Check all 4 channels including alpha.
      let maxDiff = 0, changedPx = 0
      for (let i = 0; i < tsImg.data.length; i += 4) {
        let pm = 0
        for (let c = 0; c < 4; c++) {
          const d = Math.abs(tsImg.data[i + c] - swiftImg.data[i + c])
          if (d > pm) pm = d
        }
        if (pm > 0) {
          changedPx++
          if (pm > maxDiff) maxDiff = pm
        }
      }
      if (maxDiff > worstOverall) worstOverall = maxDiff
      const key = `${job.style}-${job.theme}-${job.scale}x`
      const bucket = summary[key] ?? { frames: 0, maxChannelDiff: 0, worstId: job.id, totalChangedPx: 0 }
      bucket.frames++
      bucket.totalChangedPx += changedPx
      if (maxDiff >= bucket.maxChannelDiff) {
        bucket.maxChannelDiff = maxDiff
        bucket.worstId = job.id
      }
      summary[key] = bucket
      if (maxDiff > LIMIT) {
        failures++
        console.error(`[FAIL] ${job.id}: maxChannelDiff=${maxDiff}/255 (limit ${LIMIT}), changedPx=${changedPx}`)
        if (opts.out) {
          const d = diffImages(tsImg, swiftImg, { amplify: 20, makeHeatmap: true })
          writeFileSync(join(opts.out, `${job.id}-diff.png`), encodePng(d.heatmap))
        }
      }
    }

    console.log(`\n=== Motion Picture Parity (TS vs Swift, ${jobs.length} frames, limit <= ${LIMIT}/255) ===`)
    for (const [k, b] of Object.entries(summary)) {
      console.log(`  ${k.padEnd(22)} frames=${b.frames} maxDiff=${b.maxChannelDiff}/255 changedPx=${b.totalChangedPx} (${b.maxChannelDiff <= LIMIT ? "PASS" : "FAIL"})`)
    }
    if (opts.out) {
      writeFileSync(join(opts.out, "picture-parity-report.json"), JSON.stringify({
        generatedAt: new Date().toISOString(),
        totalFrames: jobs.length,
        limit: LIMIT,
        worstMaxChannelDiff: worstOverall,
        failures,
        summary,
      }, null, 2))
    }
    if (failures > 0) process.exit(1)
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

main()
