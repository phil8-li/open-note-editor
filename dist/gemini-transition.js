// src/gemini-transition.ts
import {
  createFeatherMask,
  createStyleLedger,
  transitionViewport,
  extractContentUnits,
  runReducedMotionCrossfade
} from "./content-transform.js";
var GEMINI_DURATION_MS = 920;
var GEMINI_REVERSE_DURATION_MS = 640;
var GEMINI_REDUCED_MOTION_MS = 160;
var GEMINI_SPARKLE_PERIOD_MS = 2133;
var GEMINI_SHIMMER_PERIOD_MS = 1400;
var GEMINI_ORBIT_PERIOD_MS = 1900;
var GEMINI_PHASE_WINDOWS = {
  prepare: [0, 0.2],
  active: [0.2, 0.44],
  reveal: [0.44, 0.74],
  settle: [0.74, 1]
};
var GEMINI_GLIDE_STAGGER = 0.24;
var GEMINI_GLIDE_SPAN = 0.6;
var SVG_NS = "http://www.w3.org/2000/svg";
var BLOCK_STAGGER_MS = 32;
var BLOCK_STAGGER_CAP_MS = 224;
var INTRA_LINE_STAGGER_MS = 16;
var MAX_SKELETON_BLOCKS = 24;
var SPARKLE_SIZE_PX = 14;
var VERTICAL_SETTLE_PX = 3;
var MAX_RICH_VERTICAL_GLIDE_PX = 24;
var CJK_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
var DIM_INK_RGB = {
  light: [130, 145, 167],
  // #8291A7 cool slate-periwinkle
  dark: [108, 126, 152]
  // #6C7E98 cool slate-periwinkle
};
var ARRIVE_RGB = {
  light: [40, 101, 185],
  // #2865B9 Gemini Cobalt Blue
  dark: [138, 180, 248]
  // #8AB4F8 Luminous Ice-Blue
};
var FALLBACK_INK_RGB = {
  light: [31, 31, 31],
  // #1F1F1F
  dark: [230, 230, 230]
  // #E6E6E6
};
var SPARKLE_STOPS = {
  light: ["#147aff", "#4285f4", "#7fcfff", "#6b8afd", "#9b72cb"],
  dark: ["#4d9bff", "#8ab4f8", "#7fcfff", "#8ea4ff", "#b689ff"]
};
function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}
function clamp(value, min, max) {
  return value <= min ? min : value >= max ? max : value;
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}
function span(t, start, end) {
  if (end <= start) return t >= end ? 1 : 0;
  return clamp01((t - start) / (end - start));
}
function round2(n) {
  return Math.round(n * 100) / 100;
}
function fmt(n) {
  const v = round2(n);
  return Object.is(v, -0) ? "0" : String(v);
}
function px(n) {
  return `${fmt(n)}px`;
}
function easeOutCubic(t) {
  const k = 1 - clamp01(t);
  return 1 - k * k * k;
}
function cubicBezier(x1, y1, x2, y2) {
  const ax = 3 * x1 - 3 * x2 + 1;
  const bx = 3 * x2 - 6 * x1;
  const cx = 3 * x1;
  const ay = 3 * y1 - 3 * y2 + 1;
  const by = 3 * y2 - 6 * y1;
  const cy = 3 * y1;
  const sampleX = (u) => ((ax * u + bx) * u + cx) * u;
  const sampleY = (u) => ((ay * u + by) * u + cy) * u;
  const slopeX = (u) => (3 * ax * u + 2 * bx) * u + cx;
  return (raw) => {
    const x = clamp01(raw);
    if (x === 0 || x === 1) return x;
    let u = x;
    for (let i = 0; i < 6; i++) {
      const err = sampleX(u) - x;
      if (Math.abs(err) < 1e-5) break;
      const d = slopeX(u);
      if (Math.abs(d) < 1e-6) break;
      u = clamp01(u - err / d);
    }
    if (Math.abs(sampleX(u) - x) > 1e-4) {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 12; i++) {
        u = (lo + hi) * 0.5;
        if (sampleX(u) < x) lo = u;
        else hi = u;
      }
    }
    return clamp01(sampleY(u));
  };
}
var EASE_GLIDE = cubicBezier(0.22, 1, 0.36, 1);
function computeGeminiPhase(elapsedMs, durationMs = GEMINI_DURATION_MS) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return { t: 1, phase: "done", prepare: 1, active: 1, reveal: 1, settle: 1 };
  }
  const t = clamp01((Number.isFinite(elapsedMs) ? elapsedMs : 0) / durationMs);
  const [p0, p1] = GEMINI_PHASE_WINDOWS.prepare;
  const [a0, a1] = GEMINI_PHASE_WINDOWS.active;
  const [r0, r1] = GEMINI_PHASE_WINDOWS.reveal;
  const [s0, s1] = GEMINI_PHASE_WINDOWS.settle;
  const prepare = span(t, p0, p1);
  const active = span(t, a0, a1);
  const reveal = span(t, r0, r1);
  const settle = span(t, s0, s1);
  let phase;
  if (t >= 1) phase = "done";
  else if (t < p1) phase = "prepare";
  else if (t < a1) phase = "active";
  else if (t < r1) phase = "reveal";
  else phase = "settle";
  return { t, phase, prepare, active, reveal, settle };
}
function geminiLinePhase(t, moveS) {
  const start = clamp01(Number.isFinite(moveS) ? moveS : 0) * GEMINI_GLIDE_STAGGER;
  return span(clamp01(t), start, start + GEMINI_GLIDE_SPAN);
}
function geminiGlideAt(t, moveS) {
  return easeOutCubic(geminiLinePhase(t, moveS));
}
function geminiSparklePath(sharpness) {
  const s = clamp01(sharpness);
  const tip = 2.5 - 1.5 * s;
  const far = 24 - tip;
  const cNear = 12.8 - 0.55 * s;
  const cMid = 8.2 - 0.8 * s;
  const cFar = 15.8 + 0.8 * s;
  const cLo = 11.2 + 0.55 * s;
  return `M12 ${fmt(tip)} C${fmt(cNear)} ${fmt(cMid)} ${fmt(cFar)} ${fmt(cLo)} ${fmt(far)} 12 C${fmt(cFar)} ${fmt(cNear)} ${fmt(cNear)} ${fmt(cFar)} 12 ${fmt(far)} C${fmt(cLo)} ${fmt(cFar)} ${fmt(cMid)} ${fmt(cNear)} ${fmt(tip)} 12 C${fmt(cMid)} ${fmt(cLo)} ${fmt(cLo)} ${fmt(cMid)} 12 ${fmt(tip)} Z`;
}
function estimateTextLineWidth(text, maxW, fontSizePx, capRatio) {
  const cap = maxW * capRatio;
  if (!text || !text.trim()) {
    return clamp(maxW * Math.min(capRatio, 0.56), Math.min(maxW, 48), Math.max(Math.min(maxW, 48), cap));
  }
  let units = 0;
  for (const ch of text.trim()) units += CJK_RE.test(ch) ? 1.65 : ch === " " ? 0.42 : 0.88;
  const approxPx = units * (fontSizePx * 0.56);
  const floor = Math.min(maxW, Math.max(48, maxW * 0.16));
  return clamp(approxPx, floor, Math.max(floor, cap));
}
function planGeminiSkeletonBars(blocks) {
  const bars = [];
  let validIndex = 0;
  for (const block of blocks) {
    if (!Number.isFinite(block.w) || !Number.isFinite(block.h) || block.w <= 0 || block.h <= 0) continue;
    const blockIndex = validIndex++;
    if (blockIndex >= MAX_SKELETON_BLOCKS) break;
    const delayMs = Math.min(blockIndex * BLOCK_STAGGER_MS, BLOCK_STAGGER_CAP_MS);
    switch (block.type) {
      case "heading": {
        const h = 18;
        const w = round2(estimateTextLineWidth(block.text, block.w, block.level === 3 ? 19 : 23, 0.65));
        const y = round2(block.y + Math.max(0, (block.h - h) * 0.42));
        bars.push({
          blockId: block.id,
          blockIndex,
          blockType: block.type,
          kind: "heading",
          x: round2(block.x),
          y,
          w,
          h,
          radius: 6,
          delayMs,
          lineIndex: 0
        });
        break;
      }
      case "bulletListItem":
      case "numberedListItem": {
        const indent = Math.min(22, Math.max(14, Math.round(block.w * 0.08)));
        const availW = Math.max(20, block.w - indent);
        const count = clamp(Math.round(block.h / 24), 1, 2);
        const lineH = 12;
        const gap = 8;
        const totalH = count * lineH + (count - 1) * gap;
        const startY = block.y + Math.max(0, Math.min(6, (block.h - totalH) * 0.5));
        bars.push({
          blockId: block.id,
          blockIndex,
          blockType: block.type,
          kind: "bullet",
          x: round2(block.x + 6),
          y: round2(startY + 3),
          w: 6,
          h: 6,
          radius: 9999,
          delayMs,
          lineIndex: 0
        });
        const ratios = [0.84, 0.58];
        for (let i = 0; i < count; i++) {
          const lineW = count === 1 && block.text ? estimateTextLineWidth(block.text, availW, 15, 0.92) : availW * ratios[i];
          bars.push({
            blockId: block.id,
            blockIndex,
            blockType: block.type,
            kind: "line",
            x: round2(block.x + indent),
            y: round2(startY + i * (lineH + gap)),
            w: round2(lineW),
            h: lineH,
            radius: 4,
            delayMs: delayMs + i * INTRA_LINE_STAGGER_MS,
            lineIndex: i
          });
        }
        break;
      }
      case "checkListItem": {
        const indent = Math.min(22, Math.max(16, Math.round(block.w * 0.08)));
        const availW = Math.max(20, block.w - indent);
        const count = clamp(Math.round(block.h / 24), 1, 2);
        const lineH = 12;
        const gap = 8;
        const totalH = count * lineH + (count - 1) * gap;
        const startY = block.y + Math.max(0, Math.min(6, (block.h - totalH) * 0.5));
        bars.push({
          blockId: block.id,
          blockIndex,
          blockType: block.type,
          kind: "checkbox",
          x: round2(block.x + 2),
          y: round2(startY),
          w: 12,
          h: 12,
          radius: 3,
          delayMs,
          lineIndex: 0
        });
        const ratios = [0.8, 0.56];
        for (let i = 0; i < count; i++) {
          const lineW = count === 1 && block.text ? estimateTextLineWidth(block.text, availW, 15, 0.92) : availW * ratios[i];
          bars.push({
            blockId: block.id,
            blockIndex,
            blockType: block.type,
            kind: "line",
            x: round2(block.x + indent),
            y: round2(startY + i * (lineH + gap)),
            w: round2(lineW),
            h: lineH,
            radius: 4,
            delayMs: delayMs + i * INTRA_LINE_STAGGER_MS,
            lineIndex: i
          });
        }
        break;
      }
      case "quote": {
        const indent = Math.min(14, Math.max(10, Math.round(block.w * 0.05)));
        const availW = Math.max(20, block.w - indent);
        const count = clamp(Math.round(block.h / 24), 1, 3);
        const lineH = 12;
        const gap = 8;
        const totalH = count * lineH + (count - 1) * gap;
        const startY = block.y + Math.max(0, Math.min(6, (block.h - totalH) * 0.5));
        bars.push({
          blockId: block.id,
          blockIndex,
          blockType: block.type,
          kind: "quote-rail",
          x: round2(block.x),
          y: round2(block.y + 2),
          w: 2.5,
          h: round2(Math.max(totalH, block.h - 4)),
          radius: 9999,
          delayMs,
          lineIndex: 0
        });
        const ratios = [0.9, 0.76, 0.52];
        for (let i = 0; i < count; i++) {
          const lineW = count === 1 && block.text ? estimateTextLineWidth(block.text, availW, 15, 0.92) : availW * ratios[i];
          bars.push({
            blockId: block.id,
            blockIndex,
            blockType: block.type,
            kind: "line",
            x: round2(block.x + indent),
            y: round2(startY + i * (lineH + gap)),
            w: round2(lineW),
            h: lineH,
            radius: 4,
            delayMs: delayMs + i * INTRA_LINE_STAGGER_MS,
            lineIndex: i
          });
        }
        break;
      }
      case "paragraph":
      default: {
        const count = clamp(Math.round(block.h / 24), 1, 3);
        const lineH = 12;
        const gap = 8;
        const totalH = count * lineH + (count - 1) * gap;
        const startY = block.y + Math.max(0, Math.min(6, (block.h - totalH) * 0.5));
        const ratios = [0.96, 0.84, 0.62];
        for (let i = 0; i < count; i++) {
          const lineW = count === 1 && block.text ? estimateTextLineWidth(block.text, block.w, 15, 0.96) : block.w * ratios[i];
          bars.push({
            blockId: block.id,
            blockIndex,
            blockType: "paragraph",
            kind: "line",
            x: round2(block.x),
            y: round2(startY + i * (lineH + gap)),
            w: round2(lineW),
            h: lineH,
            radius: 4,
            delayMs: delayMs + i * INTRA_LINE_STAGGER_MS,
            lineIndex: i
          });
        }
        break;
      }
    }
  }
  return bars;
}
function parseCssColor(value) {
  const s = value.trim().toLowerCase();
  if (!s || s === "transparent" || s === "none") return null;
  const hex = /^#([0-9a-f]{3,8})$/.exec(s);
  if (hex) {
    const digits = hex[1];
    if (digits.length === 3 || digits.length === 4) {
      const r = parseInt(digits[0] + digits[0], 16);
      const g = parseInt(digits[1] + digits[1], 16);
      const b = parseInt(digits[2] + digits[2], 16);
      const a = digits.length === 4 ? parseInt(digits[3] + digits[3], 16) / 255 : 1;
      return [r, g, b, a];
    }
    if (digits.length === 6 || digits.length === 8) {
      const r = parseInt(digits.slice(0, 2), 16);
      const g = parseInt(digits.slice(2, 4), 16);
      const b = parseInt(digits.slice(4, 6), 16);
      const a = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1;
      return [r, g, b, a];
    }
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(s);
  if (rgb) {
    const parts = rgb[1].replace(/\//g, " ").split(/[\s,]+/).filter(Boolean);
    if (parts.length >= 3) {
      const ch = (token) => token.endsWith("%") ? parseFloat(token) / 100 * 255 : parseFloat(token);
      const r = ch(parts[0]);
      const g = ch(parts[1]);
      const b = ch(parts[2]);
      const a = parts[3] !== void 0 ? parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]) : 1;
      if ([r, g, b, a].every(Number.isFinite)) {
        return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), clamp01(a)];
      }
    }
  }
  const srgb = /^color\(srgb\s+([^)]+)\)$/.exec(s);
  if (srgb) {
    const parts = srgb[1].replace(/\//g, " ").split(/\s+/).filter(Boolean);
    if (parts.length >= 3) {
      const r = parseFloat(parts[0]) * 255;
      const g = parseFloat(parts[1]) * 255;
      const b = parseFloat(parts[2]) * 255;
      const a = parts[3] !== void 0 ? parseFloat(parts[3]) : 1;
      if ([r, g, b, a].every(Number.isFinite)) {
        return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), clamp01(a)];
      }
    }
  }
  return null;
}
function toRgbOrFallback(value, fallback) {
  if (!value) return fallback;
  const parsed = parseCssColor(value);
  return parsed ? [parsed[0], parsed[1], parsed[2]] : fallback;
}
function relativeLuminance(r, g, b) {
  const lin = (channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function mixRgbCss(from, to, t) {
  const k = clamp01(t);
  const r = Math.round(lerp(from[0], to[0], k));
  const g = Math.round(lerp(from[1], to[1], k));
  const b = Math.round(lerp(from[2], to[2], k));
  return `rgb(${r}, ${g}, ${b})`;
}
function hasClassToken(el, token) {
  try {
    if (el.classList && typeof el.classList.contains === "function") {
      return el.classList.contains(token);
    }
  } catch {
  }
  const attr = el.getAttribute?.("class") ?? "";
  if (!attr) return false;
  return attr.split(/\s+/).includes(token);
}
function detectGeminiTheme(el, override) {
  if (override === "light" || override === "dark") return override;
  if (!el) return "light";
  for (let node = el; node; node = node.parentElement) {
    const dataTheme = (node.getAttribute?.("data-theme") ?? node.getAttribute?.("data-color-scheme") ?? "").toLowerCase();
    if (dataTheme === "dark") return "dark";
    if (dataTheme === "light") return "light";
    if (hasClassToken(node, "dark")) return "dark";
    if (hasClassToken(node, "light")) return "light";
  }
  const win = el.ownerDocument?.defaultView ?? null;
  if (win && typeof win.getComputedStyle === "function") {
    for (let node = el; node; node = node.parentElement) {
      let bg = "";
      try {
        bg = win.getComputedStyle(node)?.getPropertyValue("background-color")?.trim() ?? "";
      } catch {
        bg = "";
      }
      const parsed = parseCssColor(bg);
      if (parsed && parsed[3] >= 0.5) {
        return relativeLuminance(parsed[0], parsed[1], parsed[2]) <= 0.3 ? "dark" : "light";
      }
    }
    try {
      if (typeof win.matchMedia === "function" && win.matchMedia("(prefers-color-scheme: dark)")?.matches) {
        return "dark";
      }
    } catch {
    }
  }
  return "light";
}
function boxOf(el) {
  try {
    const r = el?.getBoundingClientRect?.();
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
  } catch {
    return null;
  }
}
function computed(win, el) {
  try {
    return el ? win.getComputedStyle(el) : null;
  } catch {
    return null;
  }
}
function cssValue(style, prop) {
  try {
    return style?.getPropertyValue(prop)?.trim() ?? "";
  } catch {
    return "";
  }
}
function cssNumber(style, prop, fallback = 0) {
  const value = parseFloat(cssValue(style, prop));
  return Number.isFinite(value) ? value : fallback;
}
function hasLayout(win, el) {
  if (!el || el.isConnected === false) return false;
  try {
    if (el.hasAttribute?.("hidden")) return false;
    const rects = el.getClientRects?.();
    if (rects && rects.length === 0) return false;
  } catch {
    return false;
  }
  const box = boxOf(el);
  if (!box || box.width * box.height <= 0) return false;
  return cssValue(computed(win, el), "display") !== "none";
}
function isRendered(win, el) {
  if (!hasLayout(win, el)) return false;
  const style = computed(win, el);
  if (cssValue(style, "visibility") === "hidden") return false;
  const opacity = parseFloat(cssValue(style, "opacity"));
  return !(Number.isFinite(opacity) && opacity < 0.05);
}
var Painter = class {
  cache = /* @__PURE__ */ new WeakMap();
  memo(node) {
    let map = this.cache.get(node);
    if (!map) {
      map = /* @__PURE__ */ new Map();
      this.cache.set(node, map);
    }
    return map;
  }
  attr(node, name, value) {
    const v = typeof value === "number" ? fmt(value) : value;
    const memo = this.memo(node);
    if (memo.get(name) === v) return;
    memo.set(name, v);
    node.setAttribute(name, v);
  }
  css(node, prop, value) {
    const key = `style:${prop}`;
    const memo = this.memo(node);
    if (memo.get(key) === value) return;
    memo.set(key, value);
    if (value === "") node.style.removeProperty(prop);
    else node.style.setProperty(prop, value);
  }
  opacity(node, value) {
    this.css(node, "opacity", String(Math.round(clamp01(value) * 1e3) / 1e3));
  }
  classFlag(node, baseClass, flagClass, active) {
    this.attr(node, "class", active ? `${baseClass} ${flagClass}` : baseClass);
  }
};
function html(doc, tag, className, styles = {}) {
  const el = doc.createElement(tag);
  el.setAttribute("class", className);
  for (const [prop, value] of Object.entries(styles)) el.style?.setProperty(prop, value);
  return el;
}
function svg(doc, tag, className, attrs = {}) {
  const el = doc.createElementNS(SVG_NS, tag);
  if (className) el.setAttribute("class", className);
  for (const [name, value] of Object.entries(attrs)) {
    el.setAttribute(name, typeof value === "number" ? fmt(value) : value);
  }
  return el;
}
function defaultScheduler(win) {
  const perf = win.performance ?? globalThis.performance;
  const now = () => perf && typeof perf.now === "function" ? perf.now() : Date.now();
  if (typeof win.requestAnimationFrame === "function") {
    return {
      now,
      requestFrame: (callback) => win.requestAnimationFrame(callback),
      cancelFrame: (handle) => win.cancelAnimationFrame(handle)
    };
  }
  return {
    now,
    requestFrame: (callback) => win.setTimeout(() => callback(now()), 16),
    cancelFrame: (handle) => win.clearTimeout(handle)
  };
}
function wordTypographyStyles(unit) {
  const t = unit.typography;
  const styles = {
    left: px(unit.rect.x),
    top: px(unit.rect.y),
    "font-size": px(t.fontSize),
    // Range rects wrap the inline glyph box (not the outer line box); matching rect.h prevents a vertical drop.
    "line-height": px(unit.rect.h > 0 ? unit.rect.h : t.lineHeight),
    "font-weight": t.fontWeight,
    "font-style": t.fontStyle
  };
  if (t.fontFamily) styles["font-family"] = t.fontFamily;
  if (t.letterSpacing && t.letterSpacing !== "normal") styles["letter-spacing"] = t.letterSpacing;
  if (t.wordSpacing && t.wordSpacing !== "normal" && t.wordSpacing !== "0px") styles["word-spacing"] = t.wordSpacing;
  if (t.fontVariantLigatures && t.fontVariantLigatures !== "normal") {
    styles["font-variant-ligatures"] = t.fontVariantLigatures;
  }
  if (t.textDecoration && t.textDecoration !== "none") styles["text-decoration"] = t.textDecoration;
  return styles;
}
function createBareSparkle(doc, runId, theme, x, y) {
  const gradId = `${runId}-sparkle-grad`;
  const stops = SPARKLE_STOPS[theme];
  const el = svg(doc, "svg", "one-gem-sparkle", {
    viewBox: "0 0 24 24",
    width: SPARKLE_SIZE_PX,
    height: SPARKLE_SIZE_PX,
    "aria-hidden": "true"
  });
  el.style?.setProperty("left", px(x));
  el.style?.setProperty("top", px(y));
  el.style?.setProperty("opacity", "0");
  const defs = svg(doc, "defs", null);
  const grad = svg(doc, "linearGradient", null, {
    id: gradId,
    x1: "0%",
    y1: "0%",
    x2: "100%",
    y2: "100%"
  });
  const offsets = ["0%", "28%", "52%", "76%", "100%"];
  stops.forEach((stopColor, idx) => {
    grad.appendChild(svg(doc, "stop", null, { offset: offsets[idx], "stop-color": stopColor }));
  });
  defs.appendChild(grad);
  el.appendChild(defs);
  const path = svg(doc, "path", "one-gem-sparkle-path", {
    d: geminiSparklePath(0),
    fill: `url(#${gradId})`
  });
  el.appendChild(path);
  return { el, path };
}
function pointInsideRect(pxX, pxY, r) {
  return pxX >= r.x && pxX <= r.x + r.w && pxY >= r.y && pxY <= r.y + r.h;
}
function toGeminiBlockType(raw) {
  switch (raw) {
    case "heading":
    case "bulletListItem":
    case "numberedListItem":
    case "checkListItem":
    case "quote":
      return raw;
    default:
      return "paragraph";
  }
}
function buildContentFittedBars(words, markers, richUnits, fallbackBlocks) {
  const mediaBoxes = richUnits.map((u) => u.mediaRect ?? u.rect);
  const bars = [];
  const blockOrder = /* @__PURE__ */ new Map();
  const coveredBlocks = /* @__PURE__ */ new Set();
  const markerBlocks = /* @__PURE__ */ new Set();
  const indexOfBlock = (blockId) => {
    const existing = blockOrder.get(blockId);
    if (existing !== void 0) return existing;
    const next = blockOrder.size;
    blockOrder.set(blockId, next);
    return next;
  };
  const clusters = [];
  const sortedWords = [...words].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  for (const word of sortedWords) {
    const cx = word.rect.x + word.rect.w * 0.5;
    const cy = word.rect.y + word.rect.h * 0.5;
    if (mediaBoxes.some((box) => pointInsideRect(cx, cy, box))) continue;
    const bType = toGeminiBlockType(word.blockType);
    const tolerance = Math.max(6, word.rect.h * 0.55);
    let matched = null;
    for (let i = clusters.length - 1; i >= 0; i--) {
      const candidate = clusters[i];
      if (candidate.blockId !== word.blockId) continue;
      const candidateCy = candidate.centerYSum / candidate.count;
      if (Math.abs(candidateCy - cy) <= tolerance) {
        matched = candidate;
        break;
      }
    }
    if (matched) {
      matched.minX = Math.min(matched.minX, word.rect.x);
      matched.maxRight = Math.max(matched.maxRight, word.rect.x + word.rect.w);
      matched.minY = Math.min(matched.minY, word.rect.y);
      matched.maxBottom = Math.max(matched.maxBottom, word.rect.y + word.rect.h);
      matched.centerYSum += cy;
      matched.count += 1;
    } else {
      clusters.push({
        blockId: word.blockId,
        blockType: bType,
        minX: word.rect.x,
        maxRight: word.rect.x + word.rect.w,
        minY: word.rect.y,
        maxBottom: word.rect.y + word.rect.h,
        centerYSum: cy,
        count: 1
      });
    }
  }
  clusters.sort((a, b) => a.minY - b.minY || a.minX - b.minX);
  const lineCountByBlock = /* @__PURE__ */ new Map();
  const firstLineByBlock = /* @__PURE__ */ new Map();
  const lastLineByBlock = /* @__PURE__ */ new Map();
  for (const cluster of clusters) {
    const blockIndex = indexOfBlock(cluster.blockId);
    if (blockIndex >= MAX_SKELETON_BLOCKS) continue;
    coveredBlocks.add(cluster.blockId);
    const lineIndex = lineCountByBlock.get(cluster.blockId) ?? 0;
    lineCountByBlock.set(cluster.blockId, lineIndex + 1);
    const isHeading = cluster.blockType === "heading";
    const h = isHeading ? 18 : 12;
    const radius = isHeading ? 6 : 4;
    const centerY = cluster.centerYSum / cluster.count;
    const y = round2(Math.max(0, centerY - h * 0.5));
    const w = round2(Math.max(18, cluster.maxRight - cluster.minX));
    const delayMs = Math.min(blockIndex * BLOCK_STAGGER_MS, BLOCK_STAGGER_CAP_MS) + lineIndex * INTRA_LINE_STAGGER_MS;
    const bar = {
      blockId: cluster.blockId,
      blockIndex,
      blockType: cluster.blockType,
      kind: isHeading ? "heading" : "line",
      x: round2(cluster.minX),
      y,
      w,
      h,
      radius,
      delayMs,
      lineIndex
    };
    bars.push(bar);
    if (!firstLineByBlock.has(cluster.blockId)) firstLineByBlock.set(cluster.blockId, bar);
    lastLineByBlock.set(cluster.blockId, bar);
  }
  for (const marker of markers) {
    const blockIndex = indexOfBlock(marker.blockId);
    if (blockIndex >= MAX_SKELETON_BLOCKS) continue;
    markerBlocks.add(marker.blockId);
    const delayMs = Math.min(blockIndex * BLOCK_STAGGER_MS, BLOCK_STAGGER_CAP_MS);
    const firstLine = firstLineByBlock.get(marker.blockId);
    const lastLine = lastLineByBlock.get(marker.blockId);
    if (marker.kind === "bullet" || marker.kind === "number") {
      const cy = firstLine ? firstLine.y + firstLine.h * 0.5 : marker.rect.y + marker.rect.h * 0.5;
      bars.push({
        blockId: marker.blockId,
        blockIndex,
        blockType: marker.kind === "number" ? "numberedListItem" : "bulletListItem",
        kind: "bullet",
        x: round2(marker.rect.x + Math.max(0, (marker.rect.w - 6) * 0.5)),
        y: round2(Math.max(0, cy - 3)),
        w: 6,
        h: 6,
        radius: 9999,
        delayMs,
        lineIndex: 0
      });
    } else if (marker.kind === "checkbox") {
      const cy = firstLine ? firstLine.y + firstLine.h * 0.5 : marker.rect.y + marker.rect.h * 0.5;
      bars.push({
        blockId: marker.blockId,
        blockIndex,
        blockType: "checkListItem",
        kind: "checkbox",
        x: round2(marker.rect.x + Math.max(0, (marker.rect.w - 12) * 0.5)),
        y: round2(Math.max(0, cy - 6)),
        w: 12,
        h: 12,
        radius: 3,
        delayMs,
        lineIndex: 0
      });
    } else if (marker.kind === "quote-rail") {
      const top = firstLine ? Math.min(marker.rect.y, firstLine.y) : marker.rect.y;
      const bottom = lastLine ? Math.max(marker.rect.y + marker.rect.h, lastLine.y + lastLine.h) : marker.rect.y + marker.rect.h;
      bars.push({
        blockId: marker.blockId,
        blockIndex,
        blockType: "quote",
        kind: "quote-rail",
        x: round2(marker.rect.x),
        y: round2(top),
        w: 2.5,
        h: round2(Math.max(14, bottom - top)),
        radius: 9999,
        delayMs,
        lineIndex: 0
      });
    }
  }
  const richBlockIds = new Set(richUnits.map((u) => u.blockId).filter(Boolean));
  const uncovered = fallbackBlocks.filter(
    (b) => !coveredBlocks.has(b.id) && !richBlockIds.has(b.id) && !markerBlocks.has(b.id)
  );
  if (uncovered.length > 0 && blockOrder.size < MAX_SKELETON_BLOCKS) {
    const baseOffset = blockOrder.size;
    for (const bar of planGeminiSkeletonBars(uncovered)) {
      const idx = baseOffset + bar.blockIndex;
      if (idx >= MAX_SKELETON_BLOCKS) break;
      bars.push({
        ...bar,
        blockIndex: idx,
        delayMs: Math.min(idx * BLOCK_STAGGER_MS, BLOCK_STAGGER_CAP_MS) + bar.lineIndex * INTRA_LINE_STAGGER_MS
      });
    }
  }
  return bars;
}
function collectTargetBlockElements(targetEl) {
  if (!targetEl) return [];
  try {
    const byVoiceId = Array.from(targetEl.querySelectorAll("[data-voice-block-id]"));
    if (byVoiceId.length > 0) return byVoiceId;
  } catch {
  }
  try {
    const byBlockOuter = Array.from(targetEl.querySelectorAll('[data-node-type="blockOuter"]'));
    if (byBlockOuter.length > 0) return byBlockOuter;
  } catch {
  }
  return [targetEl];
}
function measureBlockInputs(blocks, formattedBlocks, stageRect) {
  const metaById = new Map(formattedBlocks.map((b) => [b.id, b]));
  const inputs = [];
  blocks.forEach(({ el, idx, box }) => {
    if (!box || box.width <= 0 || box.height <= 0) return;
    const id = el.getAttribute?.("data-voice-block-id") || el.getAttribute?.("data-id") || `blk-${idx}`;
    const meta = metaById.get(id);
    const rawType = meta?.type ?? el.getAttribute?.("data-voice-block-type") ?? void 0;
    inputs.push({
      id,
      type: toGeminiBlockType(rawType),
      level: meta?.level,
      checked: meta?.checked,
      text: meta?.text ?? el.textContent ?? void 0,
      x: box.left - stageRect.x,
      y: box.top - stageRect.y,
      w: box.width,
      h: box.height
    });
  });
  return inputs;
}
var activeRuns = /* @__PURE__ */ new WeakMap();
var runCounter = 0;
function runGeminiTransform(options) {
  const stage = options.stageEl;
  const doc = stage?.ownerDocument ?? globalThis.document;
  const win = doc?.defaultView ?? globalThis.window;
  const direction = options.direction === "formatted-to-raw" ? "formatted-to-raw" : "raw-to-formatted";
  const forward = direction === "raw-to-formatted";
  const fallbackDuration = forward ? GEMINI_DURATION_MS : GEMINI_REVERSE_DURATION_MS;
  const requestedDuration = typeof options.durationMs === "number" && Number.isFinite(options.durationMs) ? Math.max(0, options.durationMs) : fallbackDuration;
  const settleOnPointerDown = options.settleOnPointerDown !== false;
  const showSparkle = options.showSparkle !== false;
  let resolveFinished = () => {
  };
  const finished = new Promise((resolve) => {
    resolveFinished = resolve;
  });
  let stopped = false;
  let lastPhase = null;
  const cleanups = [];
  const ledger = createStyleLedger();
  const safely = (fn) => {
    try {
      fn?.();
    } catch {
    }
  };
  const emitPhase = (phase) => {
    if (lastPhase === phase) return;
    lastPhase = phase;
    safely(() => options.onPhaseChange?.(phase));
  };
  const finish = (outcome) => {
    if (stopped) return;
    stopped = true;
    for (const cleanup of cleanups.splice(0).reverse()) safely(cleanup);
    ledger.restoreAll();
    if (stage && activeRuns.get(stage) === handle) activeRuns.delete(stage);
    if (outcome === "completed") {
      emitPhase("done");
      safely(options.onComplete);
    }
    resolveFinished(outcome);
  };
  const handle = {
    cancel: () => finish("cancelled"),
    settle: () => finish("completed"),
    finished
  };
  if (!stage || !doc || !win || typeof doc.createElement !== "function" || stage.isConnected === false) {
    finish("completed");
    return handle;
  }
  activeRuns.get(stage)?.cancel();
  activeRuns.set(stage, handle);
  const scheduler = options.scheduler ?? defaultScheduler(win);
  const startTime = scheduler.now();
  let frameHandle = null;
  cleanups.push(() => {
    if (frameHandle !== null) scheduler.cancelFrame(frameHandle);
    frameHandle = null;
  });
  let media = null;
  try {
    media = typeof win.matchMedia === "function" ? win.matchMedia("(prefers-reduced-motion: reduce)") : null;
  } catch {
    media = null;
  }
  const reduced = options.reducedMotion === true || media?.matches === true;
  if (media) {
    const onChange = () => {
      if (media?.matches) finish("completed");
    };
    try {
      if (typeof media.addEventListener === "function") {
        media.addEventListener("change", onChange);
        cleanups.push(() => media?.removeEventListener("change", onChange));
      } else if (typeof media.addListener === "function") {
        media.addListener(onChange);
        cleanups.push(() => media?.removeListener(onChange));
      }
    } catch {
    }
  }
  if (requestedDuration <= 0) {
    finish("completed");
    return handle;
  }
  if (settleOnPointerDown) {
    const onPointerDown = () => finish("completed");
    try {
      stage.addEventListener("pointerdown", onPointerDown, true);
      cleanups.push(() => stage.removeEventListener("pointerdown", onPointerDown, true));
    } catch {
    }
  }
  const startWidth = stage.clientWidth || boxOf(stage)?.width || 0;
  const onResize = () => {
    const currentWidth = stage.clientWidth || boxOf(stage)?.width || 0;
    if (Math.abs(currentWidth - startWidth) > 1) finish("completed");
  };
  try {
    win.addEventListener("resize", onResize);
    cleanups.push(() => win.removeEventListener("resize", onResize));
  } catch {
  }
  const fromEl = forward ? options.rawEl : options.formattedEl;
  const toEl = forward ? options.formattedEl : options.rawEl;
  const sourceEl = fromEl && fromEl !== toEl ? fromEl : null;
  const targetEl = toEl ?? null;
  const sourceRendered = isRendered(win, sourceEl);
  const targetRendered = hasLayout(win, targetEl);
  const sourceBox = sourceRendered && sourceEl ? boxOf(sourceEl) : null;
  const targetBox = targetRendered && targetEl ? boxOf(targetEl) : null;
  const isSplitView = Boolean(
    sourceRendered && targetRendered && sourceBox && targetBox && (sourceBox.left + sourceBox.width <= targetBox.left + 8 || targetBox.left + targetBox.width <= sourceBox.left + 8)
  );
  if (reduced) {
    const reducedDuration = Math.min(requestedDuration, GEMINI_REDUCED_MOTION_MS);
    ledger.setAttr(stage, "data-gem-active", "");
    ledger.setAttr(stage, "data-gem-direction", direction);
    ledger.setAttr(stage, "data-gem-phase", "reveal");
    let innerCompleted = false;
    const crossfade = runReducedMotionCrossfade({
      formattedEl: options.formattedEl,
      rawEl: isSplitView ? void 0 : options.rawEl,
      direction,
      durationMs: reducedDuration,
      scheduler,
      onComplete: () => {
        innerCompleted = true;
        finish("completed");
      }
    });
    cleanups.push(() => {
      if (!innerCompleted) crossfade.cancel();
    });
    emitPhase("reveal");
    return handle;
  }
  const painters = [];
  const duration = requestedDuration;
  try {
    setupContentOnly();
  } catch {
    finish("completed");
    return handle;
  }
  if (stopped) return handle;
  const phaseOrder = ["prepare", "active", "reveal", "settle"];
  let reachedPhaseIndex = -1;
  const advancePhasesTo = (index) => {
    while (reachedPhaseIndex < index && !stopped) {
      const nextPhase = phaseOrder[++reachedPhaseIndex];
      ledger.setAttr(stage, "data-gem-phase", nextPhase);
      emitPhase(nextPhase);
    }
  };
  for (const paint of painters) paint(0);
  advancePhasesTo(0);
  let firstFrame = true;
  const tick = () => {
    frameHandle = null;
    if (stopped) return;
    const now = scheduler.now();
    if (stage.isConnected === false || firstFrame && now - startTime >= 250) {
      finish("completed");
      return;
    }
    firstFrame = false;
    const elapsedMs = Math.max(0, now - startTime);
    const progress = computeGeminiPhase(elapsedMs, duration);
    for (const paint of painters) paint(progress.t);
    const idx = progress.phase === "done" ? phaseOrder.length - 1 : phaseOrder.indexOf(progress.phase);
    advancePhasesTo(idx);
    if (progress.t >= 1) {
      finish("completed");
      return;
    }
    if (!stopped) frameHandle = scheduler.requestFrame(tick);
  };
  if (scheduler.now() - startTime >= 250) finish("completed");
  else if (!stopped) frameHandle = scheduler.requestFrame(tick);
  return handle;
  function setupContentOnly() {
    const d = doc;
    const w = win;
    const paint = new Painter();
    const runId = `one-gem-${++runCounter}`;
    const theme = detectGeminiTheme(options.canvasEl ?? stage, options.theme);
    const dimInkRgb = DIM_INK_RGB[theme];
    const arriveRgb = ARRIVE_RGB[theme];
    const arriveCss = mixRgbCss(arriveRgb, arriveRgb, 0);
    const fallbackInk = FALLBACK_INK_RGB[theme];
    const stageStyle = computed(w, stage);
    const stageBox = boxOf(stage) ?? { left: 0, top: 0, width: 0, height: 0 };
    const borderLeft = stage.clientLeft || cssNumber(stageStyle, "border-left-width");
    const borderTop = stage.clientTop || cssNumber(stageStyle, "border-top-width");
    const stageW = stage.clientWidth || stageBox.width || 560;
    const stageH = stageBox.height || 240;
    const stageRect = {
      x: stageBox.left + borderLeft - (stage.scrollLeft || 0),
      y: stageBox.top + borderTop - (stage.scrollTop || 0),
      w: stageW,
      h: stageH
    };
    const blockMeta = options.formattedBlocks.map((b) => ({
      id: b.id,
      type: b.type,
      level: b.level,
      checked: b.checked,
      text: b.text
    }));
    const viewport = transitionViewport(w);
    const srcExtraction = isSplitView ? extractContentUnits(null) : extractContentUnits(sourceEl, stageRect, {
      viewport,
      idPrefix: "src",
      fallbackText: forward ? options.rawTranscript : void 0,
      blocks: forward ? void 0 : blockMeta
    });
    const dstExtraction = extractContentUnits(targetEl, stageRect, {
      viewport,
      cloneRich: false,
      idPrefix: "dst",
      fallbackText: forward ? void 0 : options.rawTranscript,
      blocks: forward ? blockMeta : void 0
    });
    const targetBlockEls = collectTargetBlockElements(targetEl);
    const visibleBlocks = targetBlockEls.map((el, idx) => ({ el, idx, box: boxOf(el) })).filter(({ box }) => !viewport || !box?.height || box.top + box.height > viewport.top && box.top < viewport.bottom);
    const fallbackInputs = measureBlockInputs(visibleBlocks, forward ? options.formattedBlocks : [], stageRect);
    const contentBars = buildContentFittedBars(
      dstExtraction.words,
      dstExtraction.markers,
      dstExtraction.rich,
      fallbackInputs
    );
    const srcRichByKey = /* @__PURE__ */ new Map();
    for (const unit of srcExtraction.rich) {
      if (!srcRichByKey.has(unit.matchKey)) srcRichByKey.set(unit.matchKey, unit);
    }
    const richShiftByBlock = /* @__PURE__ */ new Map();
    for (const dstRich of dstExtraction.rich) {
      const srcRich = srcRichByKey.get(dstRich.matchKey);
      if (srcRich && dstRich.blockId) {
        const rawDy = (srcRich.mediaRect?.y ?? srcRich.rect.y) - (dstRich.mediaRect?.y ?? dstRich.rect.y);
        if (Math.abs(rawDy) > 2) {
          richShiftByBlock.set(dstRich.blockId, clamp(rawDy, -MAX_RICH_VERTICAL_GLIDE_PX, MAX_RICH_VERTICAL_GLIDE_PX));
        }
      }
    }
    const targetBlockItems = visibleBlocks.map(({ el, idx, box }) => {
      const relY = box ? box.top - stageRect.y : idx * 32;
      const relH = box && box.height > 0 ? box.height : 28;
      const inlineColor = el.style?.getPropertyValue?.("color")?.trim();
      const compColor = cssValue(computed(w, el), "color");
      const nativeInk = inlineColor || compColor || "currentColor";
      const opaque = parseCssColor(compColor)?.[3] === 1;
      const blockId = el.getAttribute?.("data-voice-block-id") || el.getAttribute?.("data-id") || "";
      const richDy = blockId ? richShiftByBlock.get(blockId) : void 0;
      const defaultSettle = forward ? VERTICAL_SETTLE_PX : -VERTICAL_SETTLE_PX;
      const staggerFrac = targetBlockEls.length > 1 ? idx / (targetBlockEls.length - 1) * 0.025 : 0;
      const coolStart = 0.61 + staggerFrac;
      const coolEnd = coolStart + 0.11;
      return {
        el,
        y: relY,
        h: relH,
        nativeInk,
        dstCss: inlineColor || (opaque ? compColor : ""),
        verticalSettlePx: richDy !== void 0 ? richDy : defaultSettle,
        coolStart,
        coolEnd,
        settled: false
      };
    });
    const stagePos = cssValue(stageStyle, "position");
    if (!stagePos || stagePos === "static") ledger.setStyle(stage, "position", "relative");
    ledger.setAttr(stage, "data-gem-active", "");
    ledger.setAttr(stage, "data-gem-direction", direction);
    ledger.setAttr(stage, "data-gem-phase", "prepare");
    ledger.setAttr(stage, "data-gem-theme", theme);
    const layer = html(d, "div", "one-gem-layer", {
      position: "absolute",
      inset: "0",
      "pointer-events": "none",
      "z-index": "25",
      overflow: "hidden",
      background: "transparent"
    });
    layer.setAttribute("aria-hidden", "true");
    layer.setAttribute("inert", "");
    layer.setAttribute("data-gem-direction", direction);
    layer.setAttribute("data-gem-theme", theme);
    cleanups.push(() => layer.remove());
    const hasContent = contentBars.length > 0 || dstExtraction.rich.length > 0 || srcExtraction.words.length > 0 || srcExtraction.rich.length > 0;
    if (targetEl) ledger.setStyle(targetEl, "opacity", "0");
    if (sourceEl && sourceRendered && !isSplitView) {
      ledger.setStyle(sourceEl, "opacity", "0");
    }
    if (!hasContent) {
      stage.appendChild(layer);
      painters.push((t) => {
        const k = EASE_GLIDE(span(t, 0, 0.75));
        if (targetEl) ledger.setStyle(targetEl, "opacity", String(Math.round(k * 1e3) / 1e3));
        if (sourceEl && sourceRendered && !isSplitView) {
          ledger.setStyle(sourceEl, "opacity", String(Math.round((1 - k) * 1e3) / 1e3));
        }
      });
      return;
    }
    const sourceGlyphItems = [];
    let sourceGroup = null;
    if (!isSplitView && (srcExtraction.words.length > 0 || srcExtraction.rich.length > 0)) {
      sourceGroup = html(d, "div", "one-gem-source-group");
      layer.appendChild(sourceGroup);
      const srcLeft = srcExtraction.bounds.x;
      const srcSpanW = Math.max(1, srcExtraction.bounds.w);
      const srcTop = srcExtraction.bounds.y;
      const srcSpanH = Math.max(1, srcExtraction.bounds.h);
      for (const unit of srcExtraction.words) {
        const el = html(d, "span", "one-gem-source-glyph", wordTypographyStyles(unit));
        el.textContent = unit.text;
        sourceGroup.appendChild(el);
        const srcRgb = toRgbOrFallback(unit.typography.color, fallbackInk);
        const xFrac = clamp01((unit.rect.x - srcLeft) / srcSpanW);
        const yFrac = clamp01((unit.rect.y - srcTop) / srcSpanH);
        const shimmerInk = `rgba(${srcRgb.join(", ")}, 0.72)`;
        sourceGlyphItems.push({ el, srcRgb, shimmerInk, phaseOffset: xFrac * 0.22 + yFrac * 0.18 });
      }
      for (const unit of srcExtraction.rich) {
        const wrapper = html(d, "div", "one-gem-source-rich", {
          left: px(unit.rect.x),
          top: px(unit.rect.y),
          width: px(unit.rect.w),
          height: px(unit.rect.h),
          "border-radius": unit.borderRadius || "0px"
        });
        unit.clone.style?.setProperty("width", "100%");
        unit.clone.style?.setProperty("height", "100%");
        wrapper.appendChild(unit.clone);
        sourceGroup.appendChild(wrapper);
      }
    }
    const linesGroup = html(d, "div", "one-gem-content-lines");
    layer.appendChild(linesGroup);
    const shimmerBarItems = contentBars.map((bar) => {
      const kindClass = bar.kind === "line" ? "is-line" : `is-${bar.kind}`;
      const styles = {
        left: px(bar.x),
        top: px(bar.y),
        width: px(bar.w),
        height: px(bar.h),
        "border-radius": px(bar.radius),
        opacity: "0"
      };
      if (bar.kind !== "checkbox") {
        styles["animation-delay"] = `-${bar.delayMs}ms`;
      }
      const el = html(d, "div", `one-gem-content-bar ${kindClass}`, styles);
      el.setAttribute("data-gem-bar-kind", bar.kind);
      el.setAttribute("data-gem-block-id", bar.blockId);
      linesGroup.appendChild(el);
      const delayNorm = clamp(bar.delayMs / Math.max(duration, 1), 0, 0.24);
      const enterStart = 0.22 + delayNorm * 0.45;
      const enterEnd = Math.min(0.46, enterStart + 0.13);
      return {
        el,
        bar,
        enterStart,
        enterEnd,
        cy: bar.y + bar.h * 0.5
      };
    });
    const richShimmerItems = dstExtraction.rich.map((unit, idx) => {
      const media2 = unit.mediaRect ?? unit.rect;
      const radius = unit.mediaRadius || unit.borderRadius || "8px";
      const delayMs = Math.min((contentBars.length > 0 ? idx + 1 : idx) * BLOCK_STAGGER_MS, BLOCK_STAGGER_CAP_MS);
      const el = html(d, "div", "one-gem-content-rich", {
        left: px(media2.x),
        top: px(media2.y),
        width: px(media2.w),
        height: px(media2.h),
        overflow: "hidden",
        "border-radius": radius,
        opacity: "0",
        "animation-delay": `-${delayMs}ms`
      });
      el.setAttribute("data-gem-rich-kind", unit.kind);
      linesGroup.appendChild(el);
      const delayNorm = clamp(delayMs / Math.max(duration, 1), 0, 0.22);
      const enterStart = 0.22 + delayNorm * 0.45;
      const enterEnd = Math.min(0.46, enterStart + 0.14);
      return {
        el,
        enterStart,
        enterEnd,
        cy: media2.y + media2.h * 0.5
      };
    });
    const firstHeadingBar = contentBars.find((b) => b.kind === "heading");
    const firstLineBar = contentBars.find((b) => b.kind === "line");
    const sparkleAnchor = firstHeadingBar ? { x: firstHeadingBar.x, y: firstHeadingBar.y, w: firstHeadingBar.w, h: firstHeadingBar.h } : firstLineBar ? { x: firstLineBar.x, y: firstLineBar.y, w: firstLineBar.w, h: firstLineBar.h } : dstExtraction.bounds.w > 0 ? dstExtraction.bounds : null;
    const sparkle = showSparkle && sparkleAnchor ? (() => {
      const sx = sparkleAnchor.x >= SPARKLE_SIZE_PX + 4 ? sparkleAnchor.x - SPARKLE_SIZE_PX - 4 : Math.min(Math.max(0, stageW - SPARKLE_SIZE_PX - 2), sparkleAnchor.x + sparkleAnchor.w + 6);
      const sy = Math.max(0, sparkleAnchor.y + (sparkleAnchor.h - SPARKLE_SIZE_PX) * 0.5);
      const sp = createBareSparkle(d, runId, theme, sx, sy);
      layer.appendChild(sp.el);
      return sp;
    })() : null;
    const allTops = [];
    const allBottoms = [];
    for (const item of shimmerBarItems) {
      allTops.push(item.bar.y);
      allBottoms.push(item.bar.y + item.bar.h);
    }
    for (const item of richShimmerItems) {
      allTops.push(item.cy - 20);
      allBottoms.push(item.cy + 20);
    }
    for (const item of targetBlockItems) {
      allTops.push(item.y);
      allBottoms.push(item.y + item.h);
    }
    const contentTop = allTops.length > 0 ? Math.min(...allTops) : 0;
    const contentBottom = allBottoms.length > 0 ? Math.max(...allBottoms) : Math.max(stageH, 120);
    const contentH = Math.max(40, contentBottom - contentTop);
    const targetTop = targetBox ? targetBox.top - stageRect.y : 0;
    const targetH = Math.max(40, targetBox?.height || contentH);
    const targetBottom = targetTop + targetH;
    const featherPx = clamp(Math.round(contentH * 0.22), 48, 84);
    const revealMask = createFeatherMask(ledger, targetEl, targetH, featherPx, forward);
    stage.appendChild(layer);
    painters.push((t) => {
      if (sourceGroup) {
        const dimK = EASE_GLIDE(span(t, 0, 0.08));
        const srcFadeOut = EASE_GLIDE(1 - span(t, 0.105, 0.22));
        const groupOp = lerp(1, 0.94, dimK) * srcFadeOut;
        paint.opacity(sourceGroup, groupOp <= 1e-3 ? 0 : groupOp);
        const shimmerActive = t >= 0.04 && srcFadeOut > 5e-3;
        const shimmerSweep = span(t, 0.04, 0.22);
        if (groupOp > 1e-3) for (const item of sourceGlyphItems) {
          paint.classFlag(item.el, "one-gem-source-glyph", "is-shimmer", shimmerActive);
          if (shimmerActive) {
            const localSweep = clamp01((shimmerSweep - item.phaseOffset * 0.45) / (1 - item.phaseOffset * 0.35));
            paint.css(item.el, "background-position", `${fmt(lerp(100, 0, localSweep))}% 0%`);
            paint.css(item.el, "color", item.shimmerInk);
          } else {
            paint.css(item.el, "color", mixRgbCss(item.srcRgb, dimInkRgb, dimK * 0.28));
          }
        }
      }
      const revealActive = t >= 0.36;
      const revealK = EASE_GLIDE(span(t, 0.36, 0.54));
      const edgeY = forward ? lerp(contentTop - featherPx * 0.6, contentBottom + featherPx * 0.6, revealK) : lerp(contentBottom + featherPx * 0.6, contentTop - featherPx * 0.6, revealK);
      const hardBarFade = 1 - span(t, 0.46, 0.54);
      for (const item of shimmerBarItems) {
        const enterK = EASE_GLIDE(span(t, item.enterStart, item.enterEnd));
        const sweepFade = revealActive ? forward ? 1 - span(edgeY, item.cy - featherPx * 0.45, item.cy + featherPx * 0.35) : 1 - span(item.cy, edgeY - featherPx * 0.35, edgeY + featherPx * 0.45) : 1;
        const barOp = enterK * sweepFade * hardBarFade;
        paint.opacity(item.el, barOp);
        if (barOp <= 1e-3) continue;
        if (item.bar.kind === "bullet" || item.bar.kind === "checkbox") {
          const s = lerp(0.7, 1, enterK);
          paint.css(item.el, "transform", s >= 0.999 ? "" : `scale(${fmt(s)})`);
        } else if (item.bar.kind === "quote-rail") {
          const sy = lerp(0.2, 1, enterK);
          paint.css(item.el, "transform", sy >= 0.999 ? "" : `scaleY(${fmt(sy)})`);
        } else {
          const sx = lerp(0.18, 1, enterK);
          paint.css(item.el, "transform", sx >= 0.999 ? "" : `scaleX(${fmt(sx)})`);
        }
      }
      for (const item of richShimmerItems) {
        const enterK = EASE_GLIDE(span(t, item.enterStart, item.enterEnd));
        const sweepFade = revealActive ? forward ? 1 - span(edgeY, item.cy - featherPx * 0.5, item.cy + featherPx * 0.35) : 1 - span(item.cy, edgeY - featherPx * 0.35, edgeY + featherPx * 0.5) : 1;
        paint.opacity(item.el, enterK * sweepFade * hardBarFade);
      }
      if (t >= 0.54) {
        shimmerBarItems.length = 0;
        richShimmerItems.length = 0;
      }
      if (targetEl) {
        if (!revealActive) {
          ledger.setStyle(targetEl, "opacity", "0");
          revealMask(null);
        } else if (t < GEMINI_PHASE_WINDOWS.reveal[1]) {
          ledger.setStyle(targetEl, "opacity", "1");
          const localEdgePx = forward ? edgeY - targetTop : targetBottom - edgeY;
          revealMask(localEdgePx + featherPx * 0.5);
        } else {
          ledger.setStyle(targetEl, "opacity", "1");
          revealMask(null);
        }
      }
      for (const block of targetBlockItems) {
        if (!revealActive || block.settled) continue;
        const blockCy = block.y + block.h * 0.5;
        const localReveal = forward ? span(edgeY, block.y - featherPx * 0.4, blockCy + featherPx * 0.6) : span(block.y + block.h, edgeY - featherPx * 0.6, edgeY + featherPx * 0.4);
        const settledK = t >= GEMINI_PHASE_WINDOWS.reveal[1] ? 1 : EASE_GLIDE(localReveal);
        const dy = (1 - settledK) * block.verticalSettlePx;
        if (Math.abs(dy) < 0.02) {
          ledger.setStyle(block.el, "transform", "");
        } else {
          ledger.setStyle(block.el, "transform", `translate3d(0px, ${px(dy)}, 0)`);
        }
        const coolK = EASE_GLIDE(span(t, block.coolStart, block.coolEnd));
        if (coolK >= 1) {
          block.settled = Math.abs(dy) < 0.02;
          ledger.removeAttr(block.el, "data-gem-block-tint");
          ledger.setStyle(block.el, "color", block.dstCss);
        } else {
          const inkCss = coolK <= 0 ? arriveCss : `color-mix(in srgb, ${arriveCss}, ${block.nativeInk} ${fmt(coolK * 100)}%)`;
          ledger.setAttr(block.el, "data-gem-block-tint", "active");
          ledger.setStyle(block.el, "color", inkCss);
        }
      }
      if (sparkle) {
        const fadeIn = EASE_GLIDE(span(t, 0.34, 0.48));
        const fadeOut = 1 - EASE_GLIDE(span(t, 0.6, 0.74));
        const sparkleOp = clamp01(fadeIn * fadeOut);
        const rotDeg = 90 * EASE_GLIDE(span(t, 0.34, 0.74));
        const scale = lerp(0.65, 1, fadeIn) * lerp(1, 0.75, 1 - fadeOut);
        const sharpness = EASE_GLIDE(span(t, 0.38, 0.72));
        paint.opacity(sparkle.el, sparkleOp);
        paint.css(sparkle.el, "transform", `rotate(${fmt(rotDeg)}deg) scale(${fmt(scale)})`);
        paint.attr(sparkle.path, "d", geminiSparklePath(sharpness));
      }
      if (isSplitView && sourceEl) {
        const dimWave = Math.sin(clamp01(t / 0.75) * Math.PI) ** 2;
        const splitOp = 1 - 0.28 * dimWave;
        ledger.setStyle(sourceEl, "opacity", String(Math.round(splitOp * 1e3) / 1e3));
      }
      const layerOp = 1 - span(t, 0.68, 0.75);
      paint.opacity(layer, layerOp);
      if (t >= 0.75) paint.css(layer, "display", "none");
    });
  }
}
export {
  GEMINI_DURATION_MS,
  GEMINI_GLIDE_SPAN,
  GEMINI_GLIDE_STAGGER,
  GEMINI_ORBIT_PERIOD_MS,
  GEMINI_PHASE_WINDOWS,
  GEMINI_REDUCED_MOTION_MS,
  GEMINI_REVERSE_DURATION_MS,
  GEMINI_SHIMMER_PERIOD_MS,
  GEMINI_SPARKLE_PERIOD_MS,
  computeGeminiPhase,
  detectGeminiTheme,
  geminiGlideAt,
  geminiLinePhase,
  geminiSparklePath,
  planGeminiSkeletonBars,
  runGeminiTransform
};
