// src/comment-model.ts
import { createNoteAnchor } from "./engine/anchors.js";
function commentParts({ body, mentions }) {
  const runs = [];
  let cursor = 0;
  for (const { start, end, id } of mentions ?? []) {
    if (!id || !Number.isInteger(start) || !Number.isInteger(end) || start < cursor || body[start] !== "@" || end <= start + 1 || end > body.length) continue;
    if (cursor < start) runs.push({ text: body.slice(cursor, start) });
    runs.push({ text: body.slice(start, end), id });
    cursor = end;
  }
  if (cursor < body.length) runs.push({ text: body.slice(cursor) });
  return runs;
}
function editCommentDraft(draft, body, selection, inputType) {
  const old = draft.body, delta = body.length - old.length;
  if (selection && selection[0] === selection[1] && delta < 0 && inputType?.startsWith("delete")) {
    const caret = selection[0];
    selection = inputType.endsWith("Backward") ? [caret + delta, caret] : [caret, caret - delta];
  }
  let start = 0, end = old.length;
  while (start < (selection?.[0] ?? old.length) && old[start] === body[start]) start++;
  while (end > (selection?.[1] ?? start) && end + delta > start && old[end - 1] === body[end + delta - 1]) end--;
  const mentions = draft.mentions?.flatMap((m) => m.end <= start ? [m] : m.start >= end ? [{ ...m, start: m.start + delta, end: m.end + delta }] : []);
  return mentions?.length ? { body, mentions } : { body };
}
function insertCommentMention(draft, start, end, person) {
  const name = "@" + person.name;
  const next = editCommentDraft(draft, draft.body.slice(0, start) + name + " " + draft.body.slice(end), [start, end]);
  const mentions = next.mentions ?? [];
  mentions.push({ start, end: start + name.length, id: person.id });
  return { body: next.body, mentions: mentions.sort((a, b) => a.start - b.start) };
}
var leaf = (node) => node.type.name === "hardBreak" ? "\n" : "\uFFFC";
var quoteAt = (doc, from, to) => doc.textBetween(from, to, "\n", leaf);
function point(doc, pos) {
  const anchor = createNoteAnchor(doc, pos);
  return anchor && { blockId: anchor.blockId, offset: anchor.offset };
}
function commentRange(doc, from, to) {
  if (from >= to || !doc.resolve(from).parent.inlineContent || !doc.resolve(to).parent.inlineContent) return null;
  const start = point(doc, from), end = point(doc, to);
  const quote = quoteAt(doc, from, to);
  return start && end && quote ? { start, end, quote } : null;
}
function commentLookup(doc) {
  let blocks;
  return ({ blockId, offset }) => {
    if (!blocks) {
      blocks = /* @__PURE__ */ new Map();
      doc.descendants((node, pos) => {
        if (node.type.name === "blockContainer") {
          blocks.set(node.attrs.id, { pos: pos + 2, size: node.firstChild?.content.size ?? 0 });
          return node.childCount > 1;
        }
        return !node.inlineContent;
      });
    }
    const block = blocks.get(blockId);
    return block && block.pos + Math.max(0, Math.min(block.size, offset));
  };
}
function atEndpoints(doc, range, lookup) {
  const from = range && lookup(range.start), to = range && lookup(range.end);
  if (!range || from == null || to == null) return { status: "detached", range, from: -1, to: -1 };
  const attached = range.quote && to > from && quoteAt(doc, from, to) === range.quote;
  return { status: attached ? "attached" : "changed", range, from, to };
}
function locateComment(doc, range, lookup = commentLookup(doc)) {
  const location = atEndpoints(doc, range, lookup);
  if (!range || location.status !== "changed") return location;
  const { quote, start, end } = range;
  const $from = doc.resolve(location.from);
  if (quote && start.blockId === end.blockId && $from.parent.inlineContent) {
    const body = $from.parent.textBetween(0, $from.parent.content.size, "", leaf);
    let nearest = -1;
    for (let i = body.indexOf(quote); i !== -1; i = body.indexOf(quote, i + 1)) {
      if (nearest < 0 || Math.abs(i - start.offset) < Math.abs(nearest - start.offset)) nearest = i;
    }
    if (nearest >= 0) {
      const pos = $from.start() + nearest;
      return { status: "attached", range: commentRange(doc, pos, pos + quote.length), from: pos, to: pos + quote.length };
    }
  }
  return location;
}
function mapComment(old, tr, lookup = commentLookup(tr.doc)) {
  if (!old.range || !tr.docChanged) return old;
  const saved = () => atEndpoints(tr.doc, old.range, lookup);
  if (old.status === "detached") return saved();
  const side = old.status === "attached" ? 1 : -1;
  const a = tr.mapping.map(old.from, side), b = tr.mapping.map(old.to, -side);
  const from = Math.min(a, b), to = Math.max(a, b);
  const start = point(tr.doc, from), end = point(tr.doc, to);
  if (!start || !end) return saved();
  const quote = old.range.quote;
  const attached = quote && from < to && quoteAt(tr.doc, from, to) === quote;
  if (!attached && old.status === "changed") {
    const restored = saved();
    if (restored.status === "detached") return restored;
    if (restored.status === "attached") {
      const back = tr.mapping.invert();
      const left = back.map(restored.from, 1), right = back.map(restored.to, -1);
      if (left >= right || quoteAt(tr.before, left, right) !== quote) return restored;
    }
    return { status: "changed", range: old.range, from, to };
  }
  const range = from === to ? old.range : { start, end, quote };
  return { status: attached ? "attached" : "changed", range, from, to };
}
function innermostComment(spans, pos) {
  let id = null, length = Infinity;
  for (const [key, { from, to }] of spans) {
    if (from <= pos && pos < to && to - from < length) {
      id = key;
      length = to - from;
    }
  }
  return id;
}
function layoutCommentCards(cards, active) {
  const sorted = cards.slice().sort((a, b) => a.top - b.top);
  const pivot = sorted.findIndex((card) => card.id === active);
  const tops = /* @__PURE__ */ new Map();
  let ceiling = sorted[pivot]?.top ?? 0;
  let i = pivot - 1;
  for (; i >= 0; i--) {
    const card = sorted[i], top = Math.min(card.top, ceiling - card.height - 12);
    if (top < 0) break;
    tops.set(card.id, top);
    ceiling = top;
  }
  let floor = 0;
  const below = pivot < 0 ? sorted : [sorted[pivot], ...sorted.slice(0, i + 1), ...sorted.slice(pivot + 1)];
  for (const card of below) {
    const top = card.id === active ? card.top : Math.max(floor, card.top);
    tops.set(card.id, top);
    floor = top + card.height + 12;
  }
  return tops;
}
function commentPopover(line, width, height, vw, vh) {
  const y = line.bottom + 8 + height <= vh - 8 ? line.bottom + 8 : line.top - height - 8;
  return { left: Math.max(8, Math.min(line.left, vw - width - 8)), top: Math.max(8, Math.min(y, vh - height - 8)) };
}
export {
  commentLookup,
  commentParts,
  commentPopover,
  commentRange,
  editCommentDraft,
  innermostComment,
  insertCommentMention,
  layoutCommentCards,
  locateComment,
  mapComment
};
