// Zero-dependency PNG decode/encode, pixel diff, and readability math using node:zlib.
import { deflateSync, inflateSync } from "node:zlib"

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  CRC_TABLE[n] = c >>> 0
}

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const tag = Buffer.from(type, "ascii")
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0)
  return Buffer.concat([len, tag, data, crc])
}

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

/** Decodes an 8-bit non-interlaced RGB or RGBA PNG buffer into `{ width, height, data }` (RGBA). */
export function decodePng(buf) {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("Invalid PNG signature")
  }
  let width = 0, height = 0, bitDepth = 0, colorType = 0
  const idats = []
  let offset = 8
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii")
    const dataStart = offset + 8
    const data = buf.subarray(dataStart, dataStart + length)
    offset = dataStart + length + 4
    if (type === "IHDR") {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      const interlace = data[12]
      if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2 && colorType !== 0) || interlace !== 0) {
        throw new Error(`Unsupported PNG format: depth=${bitDepth} color=${colorType} interlace=${interlace}`)
      }
    } else if (type === "IDAT") {
      idats.push(data)
    } else if (type === "IEND") {
      break
    }
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1
  const stride = width * bpp
  const inflated = inflateSync(Buffer.concat(idats))
  const raw = new Uint8Array(height * stride)
  let inPos = 0
  for (let y = 0; y < height; y++) {
    const filter = inflated[inPos++]
    const row = y * stride
    const prev = row - stride
    if (filter === 0) {
      raw.set(inflated.subarray(inPos, inPos + stride), row)
    } else if (filter === 1) {
      for (let i = 0; i < stride; i++) {
        raw[row + i] = (inflated[inPos + i] + (i >= bpp ? raw[row + i - bpp] : 0)) & 0xff
      }
    } else if (filter === 2) {
      for (let i = 0; i < stride; i++) {
        raw[row + i] = (inflated[inPos + i] + (y > 0 ? raw[prev + i] : 0)) & 0xff
      }
    } else if (filter === 3) {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? raw[row + i - bpp] : 0
        const b = y > 0 ? raw[prev + i] : 0
        raw[row + i] = (inflated[inPos + i] + ((a + b) >> 1)) & 0xff
      }
    } else if (filter === 4) {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? raw[row + i - bpp] : 0
        const b = y > 0 ? raw[prev + i] : 0
        const c = (i >= bpp && y > 0) ? raw[prev + i - bpp] : 0
        raw[row + i] = (inflated[inPos + i] + paeth(a, b, c)) & 0xff
      }
    } else {
      throw new Error(`Unsupported PNG filter ${filter}`)
    }
    inPos += stride
  }
  if (bpp === 4) return { width, height, data: raw }
  const rgba = new Uint8Array(width * height * 4)
  if (bpp === 3) {
    for (let s = 0, d = 0; s < raw.length; s += 3, d += 4) {
      rgba[d] = raw[s]
      rgba[d + 1] = raw[s + 1]
      rgba[d + 2] = raw[s + 2]
      rgba[d + 3] = 255
    }
  } else {
    for (let s = 0, d = 0; s < raw.length; s++, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = raw[s]
      rgba[d + 3] = 255
    }
  }
  return { width, height, data: rgba }
}

/** Encodes an RGBA image `{ width, height, data }` into a PNG Buffer. */
export function encodePng(img, level = 3) {
  const { width, height, data } = img
  const stride = width * 4
  const raw = Buffer.allocUnsafe(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    const out = y * (stride + 1)
    raw[out] = 0 // filter None (fast & deterministic)
    raw.set(data.subarray(y * stride, y * stride + stride), out + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // 8-bit
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const compressed = deflateSync(raw, { level })
  return Buffer.concat([PNG_SIG, makeChunk("IHDR", ihdr), makeChunk("IDAT", compressed), makeChunk("IEND", Buffer.alloc(0))])
}

/** Computes per-pixel max RGB channel range across a stack of static identical-state captures. */
export function computeStaticNoiseMask(frames) {
  if (!frames.length) return { rangeMap: new Uint8Array(0), pixels: [] }
  const { width, height } = frames[0]
  const n = width * height
  const rangeMap = new Uint8Array(n)
  const pixels = []
  for (let p = 0; p < n; p++) {
    const i = p * 4
    let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0
    for (let f = 0; f < frames.length; f++) {
      const d = frames[f].data
      const r = d[i], g = d[i + 1], b = d[i + 2]
      if (r < rMin) rMin = r; if (r > rMax) rMax = r
      if (g < gMin) gMin = g; if (g > gMax) gMax = g
      if (b < bMin) bMin = b; if (b > bMax) bMax = b
    }
    const range = Math.max(rMax - rMin, gMax - gMin, bMax - bMin)
    if (range > 0) {
      rangeMap[p] = range
      pixels.push({ x: p % width, y: Math.floor(p / width), range })
    }
  }
  return { rangeMap, pixels }
}

/** Computes exact per-channel RGB diff metrics between two same-sized RGBA images (and optional amplified heatmap). */
export function diffImages(a, b, { amplify = 12, makeHeatmap = false, rect = null, noiseRangeMap = null } = {}) {
  const w = Math.min(a.width, b.width)
  const h = Math.min(a.height, b.height)
  const x0 = rect ? Math.max(0, Math.floor(rect.x)) : 0
  const y0 = rect ? Math.max(0, Math.floor(rect.y)) : 0
  const x1 = rect ? Math.min(w, Math.ceil(rect.x + rect.w)) : w
  const y1 = rect ? Math.min(h, Math.ceil(rect.y + rect.h)) : h
  const rw = Math.max(0, x1 - x0)
  const rh = Math.max(0, y1 - y0)
  const out = makeHeatmap ? new Uint8Array(rw * rh * 4) : null

  let maxChannelDiff = 0
  let rawMaxChannelDiff = 0
  let maxX = x0, maxY = y0
  let changedPixels = 0
  let rawChangedPixels = 0
  let excludedHits = 0
  let sumAbs = 0
  const totalPixels = rw * rh

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const p = y * a.width + x
      const ia = p * 4
      const ib = (y * b.width + x) * 4
      const dr = Math.abs(a.data[ia] - b.data[ib])
      const dg = Math.abs(a.data[ia + 1] - b.data[ib + 1])
      const db = Math.abs(a.data[ia + 2] - b.data[ib + 2])
      const rawM = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db)
      if (rawM > 0) {
        rawChangedPixels++
        if (rawM > rawMaxChannelDiff) rawMaxChannelDiff = rawM
      }
      // Exclude a pixel ONLY if it already flickered in static control AND its diff stays within its static range.
      const noiseRange = noiseRangeMap ? noiseRangeMap[p] : 0
      const excluded = noiseRange > 0 && rawM > 0 && rawM <= noiseRange
      if (excluded) excludedHits++
      const m = excluded ? 0 : rawM
      if (m > 0) {
        changedPixels++
        sumAbs += (dr + dg + db) / 3
        if (m > maxChannelDiff) {
          maxChannelDiff = m
          maxX = x
          maxY = y
        }
      }
      if (out) {
        const io = ((y - y0) * rw + (x - x0)) * 4
        if (m === 0) {
          // Dim neutral base from image b so diff pixels stay spatially anchored.
          const lum = (b.data[ib] * 77 + b.data[ib + 1] * 150 + b.data[ib + 2] * 29) >> 8
          const base = 18 + Math.round(lum * 0.14)
          out[io] = base
          out[io + 1] = base
          out[io + 2] = base + 4
          out[io + 3] = 255
        } else {
          const boost = Math.min(255, m * amplify + 48)
          // Small diffs (1..2/255) glow cyan; medium glow magenta; large glow bright amber-red.
          if (m <= 2) {
            out[io] = 30
            out[io + 1] = Math.max(180, boost)
            out[io + 2] = 255
          } else if (m <= 16) {
            out[io] = 255
            out[io + 1] = Math.max(70, 220 - m * 8)
            out[io + 2] = 210
          } else {
            out[io] = 255
            out[io + 1] = Math.max(40, 140 - Math.min(100, m))
            out[io + 2] = 36
          }
          out[io + 3] = 255
        }
      }
    }
  }

  return {
    maxChannelDiff,
    rawMaxChannelDiff,
    changedPixels,
    rawChangedPixels,
    excludedHits,
    totalPixels,
    changedRatio: totalPixels > 0 ? Number((changedPixels / totalPixels).toFixed(6)) : 0,
    meanAbsDiff: totalPixels > 0 ? Number((sumAbs / totalPixels).toFixed(4)) : 0,
    maxDiffAt: { x: maxX, y: maxY },
    sizeMismatch: a.width !== b.width || a.height !== b.height,
    heatmap: out ? { width: rw, height: rh, data: out } : null,
  }
}

/** Diffs two regions at potentially different vertical offsets (for selection-only untouched bottom blocks). */
export function diffAlignedRects(a, rectA, b, rectB) {
  const rw = Math.floor(Math.min(rectA.w, rectB.w, a.width - Math.max(0, rectA.x), b.width - Math.max(0, rectB.x)))
  const rh = Math.floor(Math.min(rectA.h, rectB.h, a.height - Math.max(0, rectA.y), b.height - Math.max(0, rectB.y)))
  if (rw <= 0 || rh <= 0) return { maxChannelDiff: 0, changedPixels: 0, totalPixels: 0 }
  const ax0 = Math.max(0, Math.round(rectA.x))
  const ay0 = Math.max(0, Math.round(rectA.y))
  const bx0 = Math.max(0, Math.round(rectB.x))
  const by0 = Math.max(0, Math.round(rectB.y))
  let maxChannelDiff = 0
  let changedPixels = 0
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const ia = ((ay0 + y) * a.width + (ax0 + x)) * 4
      const ib = ((by0 + y) * b.width + (bx0 + x)) * 4
      const dr = Math.abs(a.data[ia] - b.data[ib])
      const dg = Math.abs(a.data[ia + 1] - b.data[ib + 1])
      const db = Math.abs(a.data[ia + 2] - b.data[ib + 2])
      const m = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db)
      if (m > 0) {
        changedPixels++
        if (m > maxChannelDiff) maxChannelDiff = m
      }
    }
  }
  return { maxChannelDiff, changedPixels, totalPixels: rw * rh }
}

/** Crops an RGBA image safely, clamping to bounds. */
export function cropImage(img, rect) {
  const x0 = Math.max(0, Math.floor(rect.x))
  const y0 = Math.max(0, Math.floor(rect.y))
  const x1 = Math.min(img.width, Math.ceil(rect.x + rect.w))
  const y1 = Math.min(img.height, Math.ceil(rect.y + rect.h))
  const w = Math.max(1, x1 - x0)
  const h = Math.max(1, y1 - y0)
  const data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, y0 + y)
    const srcStart = (sy * img.width + x0) * 4
    const copyW = Math.min(w, img.width - x0)
    data.set(img.data.subarray(srcStart, srcStart + copyW * 4), y * w * 4)
  }
  return { width: w, height: h, data }
}

/** Computes a luminance-deviation (contrast-from-background) Float32Array for an RGBA image. */
export function contrastMap(img, bgRgb) {
  const { width, height, data } = img
  const out = new Float32Array(width * height)
  const [br, bg, bb] = bgRgb
  const bgLum = 0.2126 * br + 0.7152 * bg + 0.0722 * bb
  for (let i = 0, p = 0; p < out.length; p++, i += 4) {
    const lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
    // Use luminance contrast so hue shifts (e.g. blue/lilac tint on crisp glyphs) remain readable.
    out[p] = Math.abs(lum - bgLum)
  }
  return { width, height, values: out }
}

/**
 * Continuous Dice similarity between a frame's contrast map and a reference contrast map inside
 * `rect`, allowing small vertical shift `dy in [-maxShiftY, maxShiftY]` so a 3px vertical settle
 * does not falsely count as unreadable while shimmer bars, dotted lines, and fades drop sharply.
 */
export function lineReadabilityScore(frameMap, refMap, rect, maxShiftY = 4, minShiftY = -maxShiftY) {
  const x0 = Math.max(0, Math.floor(rect.x) - 1)
  const x1 = Math.min(refMap.width, Math.ceil(rect.x + rect.w) + 1)
  const y0 = Math.max(0, Math.floor(rect.y) - 1)
  const y1 = Math.min(refMap.height, Math.ceil(rect.y + rect.h) + 1)
  if (x1 <= x0 || y1 <= y0) return 1

  const w = refMap.width
  const rv = refMap.values
  const fv = frameMap.values

  let best = 0
  for (let dy = minShiftY; dy <= maxShiftY; dy++) {
    let dot = 0
    let normF = 0
    let normR = 0
    for (let y = y0; y < y1; y++) {
      const fy = y + dy
      if (fy < 0 || fy >= frameMap.height) continue
      const rRow = y * w
      const fRow = fy * frameMap.width
      for (let x = x0; x < x1; x++) {
        const b = rv[rRow + x]
        const a = fv[fRow + x]
        // Ignore sub-threshold background noise (< 4/255).
        const bb = b > 4 ? b : 0
        const aa = a > 4 ? a : 0
        dot += aa * bb
        normF += aa * aa
        normR += bb * bb
      }
    }
    if (normR < 100) return 1 // empty line
    const dice = (2 * dot) / (normF + normR + 1e-6)
    if (dice > best) best = dice
  }
  return best
}

/**
 * Masked ink-retention ratio inside `rect` (fraction of reference glyph luminance contrast present
 * at each glyph pixel, capped at 1 per pixel and penalized if excess non-glyph blur/bar dominates).
 * Allowing small vertical shift `dy in [-maxShiftY, maxShiftY]` keeps a 3px settle readable.
 */
export function lineInkRetention(frameMap, refMap, rect, maxShiftY = 4, minShiftY = -maxShiftY) {
  const x0 = Math.max(0, Math.floor(rect.x) - 1)
  const x1 = Math.min(refMap.width, Math.ceil(rect.x + rect.w) + 1)
  const y0 = Math.max(0, Math.floor(rect.y) - 1)
  const y1 = Math.min(refMap.height, Math.ceil(rect.y + rect.h) + 1)
  if (x1 <= x0 || y1 <= y0) return 1

  const w = refMap.width
  const rv = refMap.values
  const fv = frameMap.values
  let best = 0
  for (let dy = minShiftY; dy <= maxShiftY; dy++) {
    let retained = 0
    let refSum = 0
    let bgNoise = 0
    let bgCount = 0
    for (let y = y0; y < y1; y++) {
      const fy = y + dy
      if (fy < 0 || fy >= frameMap.height) continue
      const rRow = y * w
      const fRow = fy * frameMap.width
      for (let x = x0; x < x1; x++) {
        const b = rv[rRow + x]
        const a = fv[fRow + x]
        if (b > 12) {
          refSum += b
          retained += a < b ? a : b
        } else {
          bgNoise += a > 8 ? a : 0
          bgCount++
        }
      }
    }
    if (refSum < 50) return 1
    // Penalize opaque shimmer bars filling the background around glyphs.
    const meanBg = bgCount > 0 ? bgNoise / bgCount : 0
    const clutterPenalty = meanBg > 12 ? Math.max(0, 1 - (meanBg - 12) / 50) : 1
    const score = (retained / refSum) * clutterPenalty
    if (score > best) best = score
  }
  return best
}

/** Counts pixels in `rect` whose distance from `bgRgb` exceeds `threshold`. */
export function countInkPixels(img, bgRgb, rect, threshold = 24) {
  const x0 = Math.max(0, Math.floor(rect.x))
  const y0 = Math.max(0, Math.floor(rect.y))
  const x1 = Math.min(img.width, Math.ceil(rect.x + rect.w))
  const y1 = Math.min(img.height, Math.ceil(rect.y + rect.h))
  const [br, bg, bb] = bgRgb
  let count = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4
      const d = Math.abs(img.data[i] - br) + Math.abs(img.data[i + 1] - bg) + Math.abs(img.data[i + 2] - bb)
      if (d > threshold) count++
    }
  }
  return count
}

/** Samples background RGB from the top-left / top-right / bottom-left / bottom-right corners (median). */
export function sampleBackgroundRgb(img) {
  const pts = [
    [2, 2], [img.width - 3, 2], [2, img.height - 3], [img.width - 3, img.height - 3],
    [Math.floor(img.width / 2), 2], [img.width - 3, Math.floor(img.height / 2)],
  ]
  const rs = [], gs = [], bs = []
  for (const [x, y] of pts) {
    const cx = Math.max(0, Math.min(img.width - 1, x))
    const cy = Math.max(0, Math.min(img.height - 1, y))
    const i = (cy * img.width + cx) * 4
    rs.push(img.data[i])
    gs.push(img.data[i + 1])
    bs.push(img.data[i + 2])
  }
  const med = arr => arr.sort((a, b) => a - b)[Math.floor(arr.length / 2)]
  return [med(rs), med(gs), med(bs)]
}

/** WCAG 2.x relative luminance & contrast ratio. */
export function contrastRatio(rgb1, rgb2) {
  const rel = ([r, g, b]) => {
    const ch = [r, g, b].map(v => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
  }
  const l1 = rel(rgb1), l2 = rel(rgb2)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}
