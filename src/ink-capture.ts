import { INK_PARAGRAPH, INK_LIST } from "./motion-spec.ts"
import { unionRects, type ContentExtraction, type ContentRect, type MarkerUnit, type WordUnit } from "./content-transform.ts"

export type Line = {
  words: WordUnit[]
  box: ContentRect
  marker?: MarkerUnit
}

export type Pair = {
  from?: Line
  to?: Line
  a: ContentRect
  b: ContentRect
  id: string
  newHeading: boolean
  strength: number
  rtl: boolean
  start: number
  span: number
  lead: number
  same: boolean
  center: number
}

function lines(content: ContentExtraction): Line[] {
  const markers = new Map(content.markers.map(m => [m.blockId, m]))
  const lines = new Map<number, WordUnit[]>()
  for (const w of content.words) {
    if (!lines.has(w.lineIndex)) lines.set(w.lineIndex, [])
    lines.get(w.lineIndex)!.push(w)
  }
  return Array.from(lines.values(), words => {
    const id = words[0].blockId
    const marker = markers.get(id)
    markers.delete(id)
    return { words, box: unionRects(words.map(w => w.rect)), marker }
  })
}

export function pairLines(before: ContentExtraction, after: ContentExtraction) {
  const source = lines(before), target = lines(after)
  const pairs: Pair[] = []
  function push(from?: Line, to?: Line) {
    const a = (from ?? to!).box, b = (to ?? from!).box
    const oldType = from?.words[0].blockType, newType = to?.words[0].blockType
    const newHeading = newType === "heading" && oldType !== "heading"
    const strength = newHeading ? 1 : oldType === newType ? INK_PARAGRAPH : INK_LIST
    const id = (to ?? from!).words[0].blockId
    const same = !!from && !!to && Math.abs(a.x - b.x) < .1 && Math.abs(a.w - b.w) < .1 && a.h === b.h
      && from.words.length === to.words.length && from.words.every((word, i) => word.text === to.words[i].text)
    pairs.push({ from, to, a, b, id, newHeading, strength, start: 0, span: 0, lead: 0, rtl: false, same, center: 0 })
  }
  let i = 0, j = 0
  // Stay monotone over wraps and splits. Do not send a word across the column
  // to follow the next line: newly wrapped lines form in place instead.
  const matches = (a?: Line, b?: Line) => a && b && a.words[0].norm === b.words[0].norm
  while (i < source.length && j < target.length) {
    if (!matches(source[i], target[j])) {
      if (matches(source[i + 1], target[j])) { push(source[i++]); continue }
      if (matches(source[i], target[j + 1])) { push(undefined, target[j++]); continue }
    }
    push(source[i++], target[j++])
  }
  while (i < source.length) push(source[i++])
  while (j < target.length) push(undefined, target[j++])
  return pairs
}

function drawMarker(ctx: CanvasRenderingContext2D, m: MarkerUnit, y: number) {
  const { x, w, h } = m.rect
  ctx.save()
  ctx.lineWidth = 1.5
  if (m.kind === "number") {
    ctx.textAlign = "right"
    ctx.fillText(m.label ?? "", x + w - 5, y)
  } else if (m.kind === "quote-rail") {
    ctx.fillRect(x, m.rect.y, w, h)
  } else if (m.kind === "checkbox") {
    ctx.beginPath()
    ctx.roundRect(x + .75, m.rect.y + .75, w - 1.5, h - 1.5, 3)
    if (m.checked) {
      ctx.fill()
      ctx.globalCompositeOperation = "destination-out"
      ctx.beginPath()
      ctx.moveTo(x + .24 * w, m.rect.y + .50 * h)
      ctx.lineTo(x + .45 * w, m.rect.y + .72 * h)
      ctx.lineTo(x + .77 * w, m.rect.y + .27 * h)
    }
    ctx.stroke()
  } else {
    ctx.beginPath()
    ctx.arc(x + w / 2, m.rect.y + h / 2, Math.min(w, h) / 2, 0, 2 * Math.PI)
    ctx.fill()
  }
  ctx.restore()
}

/** One transparent mask per state. All coordinates are page points, even on 3×. */
export function capture(doc: Document, rows: Pair[], dpr: number, frame: ContentRect, height: number, side: "from" | "to") {
  const canvas = doc.createElement("canvas")
  canvas.width = Math.ceil(frame.w * dpr)
  canvas.height = Math.ceil(height * dpr)
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("Missing text rasterizer")
  ctx.scale(canvas.width / frame.w, canvas.height / height)
  ctx.translate(-frame.x, 0)
  ctx.textAlign = "left"
  ctx.textBaseline = "alphabetic"
  for (const row of rows) {
    const line = row[side]
    if (!line) continue
    ctx.save()
    ctx.translate(0, row.center - line.box.y - line.box.h / 2)
    ctx.direction = row.rtl ? "rtl" : "ltr"
    for (const word of line.words) {
      const { typography: t, rect: r, text } = word
      ctx.font = `${t.fontStyle} ${t.fontWeight} ${t.fontSize}px ${t.fontFamily}`
      ctx.letterSpacing = t.letterSpacing && t.letterSpacing !== "normal" ? t.letterSpacing : "0px"
      const metrics = ctx.measureText(text)
      const y = r.y + (r.h + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2
      ctx.fillText(text, r.x, y)
      if (t.textDecoration?.includes("underline")) ctx.fillRect(r.x, y + 2, r.w, 1)
      if (t.textDecoration?.includes("line-through")) ctx.fillRect(r.x, y - .3 * t.fontSize, r.w, 1)
      if (word === line.words[0] && line.marker) drawMarker(ctx, line.marker, y)
    }
    ctx.restore()
  }
  return ctx
}
