// src/ink-capture.ts
import { INK_PARAGRAPH, INK_LIST } from "./motion-spec.js";
import { unionRects } from "./content-transform.js";
function lines(content) {
  const markers = new Map(content.markers.map((m) => [m.blockId, m]));
  const lines2 = /* @__PURE__ */ new Map();
  for (const w of content.words) {
    if (!lines2.has(w.lineIndex)) lines2.set(w.lineIndex, []);
    lines2.get(w.lineIndex).push(w);
  }
  return Array.from(lines2.values(), (words) => {
    const id = words[0].blockId;
    const marker = markers.get(id);
    markers.delete(id);
    return { words, box: unionRects(words.map((w) => w.rect)), marker };
  });
}
function pairLines(before, after) {
  const source = lines(before), target = lines(after);
  const pairs = [];
  function push(from, to) {
    const a = (from ?? to).box, b = (to ?? from).box;
    const oldType = from?.words[0].blockType, newType = to?.words[0].blockType;
    const newHeading = newType === "heading" && oldType !== "heading";
    const strength = newHeading ? 1 : oldType === newType ? INK_PARAGRAPH : INK_LIST;
    const id = (to ?? from).words[0].blockId;
    const same = !!from && !!to && Math.abs(a.x - b.x) < 0.1 && Math.abs(a.w - b.w) < 0.1 && a.h === b.h && from.words.length === to.words.length && from.words.every((word, i2) => word.text === to.words[i2].text);
    pairs.push({ from, to, a, b, id, newHeading, strength, start: 0, span: 0, lead: 0, rtl: false, same, center: 0 });
  }
  let i = 0, j = 0;
  const matches = (a, b) => a && b && a.words[0].norm === b.words[0].norm;
  while (i < source.length && j < target.length) {
    if (!matches(source[i], target[j])) {
      if (matches(source[i + 1], target[j])) {
        push(source[i++]);
        continue;
      }
      if (matches(source[i], target[j + 1])) {
        push(void 0, target[j++]);
        continue;
      }
    }
    push(source[i++], target[j++]);
  }
  while (i < source.length) push(source[i++]);
  while (j < target.length) push(void 0, target[j++]);
  return pairs;
}
function drawMarker(ctx, m, y) {
  const { x, w, h } = m.rect;
  ctx.save();
  ctx.lineWidth = 1.5;
  if (m.kind === "number") {
    ctx.textAlign = "right";
    ctx.fillText(m.label ?? "", x + w - 5, y);
  } else if (m.kind === "quote-rail") {
    ctx.fillRect(x, m.rect.y, w, h);
  } else if (m.kind === "checkbox") {
    ctx.beginPath();
    ctx.roundRect(x + 0.75, m.rect.y + 0.75, w - 1.5, h - 1.5, 3);
    if (m.checked) {
      ctx.fill();
      ctx.globalCompositeOperation = "destination-out";
      ctx.beginPath();
      ctx.moveTo(x + 0.24 * w, m.rect.y + 0.5 * h);
      ctx.lineTo(x + 0.45 * w, m.rect.y + 0.72 * h);
      ctx.lineTo(x + 0.77 * w, m.rect.y + 0.27 * h);
    }
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(x + w / 2, m.rect.y + h / 2, Math.min(w, h) / 2, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.restore();
}
function capture(doc, rows, dpr, frame, height, side) {
  const canvas = doc.createElement("canvas");
  canvas.width = Math.ceil(frame.w * dpr);
  canvas.height = Math.ceil(height * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Missing text rasterizer");
  ctx.scale(canvas.width / frame.w, canvas.height / height);
  ctx.translate(-frame.x, 0);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  for (const row of rows) {
    const line = row[side];
    if (!line) continue;
    ctx.save();
    ctx.translate(0, row.center - line.box.y - line.box.h / 2);
    ctx.direction = row.rtl ? "rtl" : "ltr";
    for (const word of line.words) {
      const { typography: t, rect: r, text } = word;
      ctx.font = `${t.fontStyle} ${t.fontWeight} ${t.fontSize}px ${t.fontFamily}`;
      ctx.letterSpacing = t.letterSpacing && t.letterSpacing !== "normal" ? t.letterSpacing : "0px";
      const metrics = ctx.measureText(text);
      const y = r.y + (r.h + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
      ctx.fillText(text, r.x, y);
      if (t.textDecoration?.includes("underline")) ctx.fillRect(r.x, y + 2, r.w, 1);
      if (t.textDecoration?.includes("line-through")) ctx.fillRect(r.x, y - 0.3 * t.fontSize, r.w, 1);
      if (word === line.words[0] && line.marker) drawMarker(ctx, line.marker, y);
    }
    ctx.restore();
  }
  return ctx;
}
export {
  capture,
  pairLines
};
