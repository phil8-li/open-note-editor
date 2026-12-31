import * as spec from "./motion-spec.ts"

/** Every row has the same vertical clock. No horizontal or type-size interpolation. */
export function inkGlide(ms: number) {
  const progress = Math.max(0, Math.min(1, ms / spec.INK_GLIDE_MS))
  return 1 - Math.pow(1 - progress, spec.INK_GLIDE_POWER)
}

/** Signed lead encodes reading order. Even on a long heading the hairline leads by at most one short word. */
export function inkLineTiming(distance: number, width: number, heading: boolean, rtl: boolean) {
  const span = heading ? spec.INK_HEADING_SPAN : spec.INK_TEXT_SPAN
  const start = spec.INK_FIRST_LINE + spec.INK_STAGGER * distance * (1 - spec.INK_ACCELERATION * (1 - distance))
  const lead = Math.min(spec.INK_LEAD_MS, span * spec.INK_LEAD_PX / Math.max(1, width))
  return { start, span, lead: rtl ? -lead : lead }
}

/**
 * Resolves any CSS color (`oklch()`, `lab()`, `color(display-p3 ...)`, `rgb()`, `hsl()`, hex) to
 * normalized sRGB `[0..1, 0..1, 0..1]` for the WebGL2 ink uniform. Falls back to theme ink when
 * no 2D canvas is available (e.g. headless DOM tests) and the input is not `rgb()`/`rgba()`.
 */
export function resolveInkRgb(doc: Pick<Document, "createElement"> | null | undefined, color: string, dark: boolean): [number, number, number] {
  if (/^rgba?\(/i.test(color)) {
    const m = color.match(/[\d.]+/g)
    if (m && m.length >= 3) {
      const pct = color.includes("%")
      const scale = pct ? 100 : 255
      return [Number(m[0]) / scale, Number(m[1]) / scale, Number(m[2]) / scale]
    }
  }
  try {
    const canvas = doc?.createElement("canvas")
    if (canvas) {
      canvas.width = 1
      canvas.height = 1
      const ctx = canvas.getContext?.("2d", { colorSpace: "srgb" }) ?? canvas.getContext?.("2d")
      if (ctx) {
        ctx.clearRect(0, 0, 1, 1)
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
        const d = ctx.getImageData(0, 0, 1, 1).data
        if (d[3] > 0) return [d[0] / 255, d[1] / 255, d[2] / 255]
      }
    }
  } catch { /* fall through to theme ink */ }
  return dark ? [240 / 255, 240 / 255, 240 / 255] : [25 / 255, 25 / 255, 25 / 255]
}

/** A page-locked offset is the only source of variation. It cannot alter timing or reach. */
export function inkMaterial(seed: number) {
  const offset = [seed & spec.MOTION_HASH_MASK, seed >>> 16] as const
  return { offset, headingReach: spec.INK_HEADING_REACH, bodyReach: spec.INK_BODY_REACH, bend: spec.INK_BEND }
}
