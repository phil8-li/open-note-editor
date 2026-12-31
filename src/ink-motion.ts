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

/** A page-locked offset is the only source of variation. It cannot alter timing or reach. */
export function inkMaterial(seed: number) {
  const offset = [seed & spec.MOTION_HASH_MASK, seed >>> 16] as const
  return { offset, headingReach: spec.INK_HEADING_REACH, bodyReach: spec.INK_BODY_REACH, bend: spec.INK_BEND }
}
