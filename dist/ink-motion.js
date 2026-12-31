// src/ink-motion.ts
import * as spec from "./motion-spec.js";
function inkGlide(ms) {
  const progress = Math.max(0, Math.min(1, ms / spec.INK_GLIDE_MS));
  return 1 - Math.pow(1 - progress, spec.INK_GLIDE_POWER);
}
function inkLineTiming(distance, width, heading, rtl) {
  const span = heading ? spec.INK_HEADING_SPAN : spec.INK_TEXT_SPAN;
  const start = spec.INK_FIRST_LINE + spec.INK_STAGGER * distance * (1 - spec.INK_ACCELERATION * (1 - distance));
  const lead = Math.min(spec.INK_LEAD_MS, span * spec.INK_LEAD_PX / Math.max(1, width));
  return { start, span, lead: rtl ? -lead : lead };
}
function resolveInkRgb(doc, color, dark) {
  if (/^rgba?\(/i.test(color)) {
    const m = color.match(/[\d.]+/g);
    if (m && m.length >= 3) {
      const pct = color.includes("%");
      const scale = pct ? 100 : 255;
      return [Number(m[0]) / scale, Number(m[1]) / scale, Number(m[2]) / scale];
    }
  }
  try {
    const canvas = doc?.createElement("canvas");
    if (canvas) {
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext?.("2d", { colorSpace: "srgb" }) ?? canvas.getContext?.("2d");
      if (ctx) {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        if (d[3] > 0) return [d[0] / 255, d[1] / 255, d[2] / 255];
      }
    }
  } catch {
  }
  return dark ? [240 / 255, 240 / 255, 240 / 255] : [25 / 255, 25 / 255, 25 / 255];
}
function inkMaterial(seed) {
  const offset = [seed & spec.MOTION_HASH_MASK, seed >>> 16];
  return { offset, headingReach: spec.INK_HEADING_REACH, bodyReach: spec.INK_BODY_REACH, bend: spec.INK_BEND };
}
export {
  inkGlide,
  inkLineTiming,
  inkMaterial,
  resolveInkRgb
};
