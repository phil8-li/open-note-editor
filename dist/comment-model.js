// src/comment-model.ts
import { AttrStep } from "@tiptap/pm/transform";
function commentParts({ body: body2, mentions }) {
  const runs = [];
  let cursor = 0;
  for (const { start, end, id } of mentions ?? []) {
    if (!id || !Number.isInteger(start) || !Number.isInteger(end) || start < cursor || body2[start] !== "@" || end <= start + 1 || end > body2.length) continue;
    if (cursor < start) runs.push({ text: body2.slice(cursor, start) });
    runs.push({ text: body2.slice(start, end), id });
    cursor = end;
  }
  if (cursor < body2.length) runs.push({ text: body2.slice(cursor) });
  return runs;
}
function editCommentDraft(draft, body2, selection, inputType) {
  const old = draft.body, delta = body2.length - old.length;
  if (selection && selection[0] === selection[1] && delta < 0 && inputType?.startsWith("delete")) {
    const caret = selection[0];
    selection = inputType.endsWith("Backward") ? [caret + delta, caret] : [caret, caret - delta];
  }
  let start = 0, end = old.length;
  while (start < (selection?.[0] ?? old.length) && old[start] === body2[start]) start++;
  while (end > (selection?.[1] ?? start) && end + delta > start && old[end - 1] === body2[end + delta - 1]) end--;
  const mentions = draft.mentions?.flatMap((m) => m.end <= start ? [m] : m.start >= end ? [{ ...m, start: m.start + delta, end: m.end + delta }] : []);
  return mentions?.length ? { body: body2, mentions } : { body: body2 };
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
var only = (text, part) => {
  const index = text.indexOf(part);
  return index >= 0 && text.indexOf(part, index + 1) < 0 ? index : -1;
};
function blockAt(doc, pos) {
  const p = doc.resolve(pos);
  if (!p.parent.inlineContent) return null;
  for (let depth = p.depth - 1; depth > 0; depth--) {
    const node = p.node(depth);
    if (node.type.name === "blockContainer" && node.attrs.id) return { node, pos: p.start(depth) + 1 };
  }
  return null;
}
var point = (block, pos) => ({ blockId: block.node.attrs.id, offset: pos - block.pos });
var body = ({ node }) => quoteAt(node.firstChild, 0, node.firstChild.content.size);
function commentRange(doc, from, to, revision) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= to || to > doc.content.size) return null;
  const a = blockAt(doc, from), b = blockAt(doc, to);
  if (!a || !b) return null;
  const quote = quoteAt(doc, from, to);
  if (!quote) return null;
  const start = point(a, from), end = point(b, to);
  const before = quoteAt(doc, a.pos, from).slice(-64).replace(/^[\uDC00-\uDFFF]/, "");
  const after = quoteAt(doc, to, b.pos + b.node.firstChild.content.size).slice(0, 64).replace(/[\uD800-\uDBFF]$/, "");
  return {
    version: 1,
    start,
    end,
    quote,
    before,
    after,
    unique: a.pos === b.pos && only(body(a), quote) >= 0,
    ...revision !== void 0 && { revision }
  };
}
function commentLookup(doc) {
  let blocks;
  return (id) => {
    if (!blocks) {
      blocks = /* @__PURE__ */ new Map();
      doc.descendants((node, pos) => {
        if (node.type.name === "blockContainer") {
          const id2 = node.attrs.id;
          blocks.set(id2, blocks.has(id2) ? null : { node, pos: pos + 2 });
          return node.childCount > 1;
        }
        return !node.inlineContent;
      });
    }
    return blocks.get(id);
  };
}
var missing = (range, detached) => ({ status: detached ? "detached" : "changed", range, from: -1, to: -1 });
function attached(range, from, to, first = range.start.blockId, last = range.end.blockId) {
  const result = { status: "attached", range, from, to };
  if (first !== range.start.blockId || last !== range.end.blockId) result.moved = [first, last];
  return result;
}
function locateComment(doc, range, revision, lookup = commentLookup(doc)) {
  if (!range || range.version !== 1) return missing(range, !range);
  const { start, end, quote, before, after, unique } = range;
  const a = lookup(start.blockId), b = lookup(end.blockId);
  if (!a || !b) return missing(range, a === void 0 || b === void 0);
  if (!quote || a.pos > b.pos || !Number.isInteger(start.offset) || !Number.isInteger(end.offset)) return missing(range, false);
  const from = a.pos + start.offset, to = b.pos + end.offset;
  const exact = start.offset >= 0 && end.offset >= 0 && start.offset <= a.node.firstChild.content.size && end.offset <= b.node.firstChild.content.size && from < to && quoteAt(doc, from, to) === quote;
  if (exact && (a !== b || revision !== void 0 && revision === range.revision)) return attached(range, from, to);
  if (a === b && a.node.firstChild.inlineContent) {
    const text = body(a);
    const context = only(text, before + quote + after);
    const offset = context >= 0 ? context + before.length : unique ? only(text, quote) : -1;
    if (offset >= 0) return attached(range, a.pos + offset, a.pos + offset + quote.length);
  }
  return missing(range, false);
}
function commentChanges(tr) {
  let from = Infinity, to = -1;
  const identities = /* @__PURE__ */ new Set();
  function collect(doc, start, end) {
    doc.nodesBetween(start, end, (node) => {
      if (node.type.name === "blockContainer") identities.add(node.attrs.id);
      return !node.inlineContent;
    });
  }
  const edited = /* @__PURE__ */ new Map();
  for (let i = tr.steps.length - 1; i >= 0; i--) {
    const step = tr.steps[i], map = tr.mapping.maps[i];
    const before = tr.docs[i], after = tr.docs[i + 1] ?? tr.doc;
    if (step instanceof AttrStep && step.attr === "id") {
      identities.add(before.nodeAt(step.pos).attrs.id);
      identities.add(after.nodeAt(step.pos).attrs.id);
    }
    if (to >= 0) {
      const back = map.invert();
      from = back.map(from, -1);
      to = back.map(to, 1);
    }
    map.forEach((left, right, start, end) => {
      from = Math.min(from, left);
      to = Math.max(to, right);
      const a = blockAt(before, left), b = blockAt(after, start);
      if (!a || !b || !before.resolve(left).sameParent(before.resolve(right)) || !after.resolve(start).sameParent(after.resolve(end))) {
        collect(before, left, right);
        collect(after, start, end);
      } else if (!edited.has(b.node.attrs.id)) edited.set(b.node.attrs.id, b.node);
    });
  }
  return { from, to, identities, edited, delta: tr.doc.content.size - tr.before.content.size, lookup: commentLookup(tr.doc) };
}
function remember(doc, pos) {
  const block = blockAt(doc, pos);
  return { ...point(block, pos), content: block.node.content };
}
function mapComment(old, tr, change = commentChanges(tr)) {
  const { range } = old;
  if (!range || !tr.docChanged || range.version !== 1) return old;
  const { identities, edited, lookup } = change;
  const memory = old.remembered;
  const structural = identities.has(old.moved?.[0] ?? range.start.blockId) || identities.has(old.moved?.[1] ?? range.end.blockId);
  const retry = memory?.some((p) => identities.has(p.blockId) || edited.get(p.blockId)?.content.eq(p.content));
  if (old.from < 0 && !retry) {
    if (structural && !memory) return missing(range, lookup(range.start.blockId) === void 0 || lookup(range.end.blockId) === void 0);
    return old;
  }
  if (!structural && !retry) {
    if (old.to < change.from) return old;
    if (old.from > change.to) {
      const { delta } = change;
      return delta ? { ...old, from: old.from + delta, to: old.to + delta } : old;
    }
  }
  const side = old.status === "attached" ? 1 : -1;
  let from = old.from < 0 ? -1 : tr.mapping.map(old.from, side);
  let to = old.to < 0 ? -1 : tr.mapping.map(old.to, -side);
  if (from > to) [from, to] = [to, from];
  const left = from >= 0 && blockAt(tr.doc, from), right = to >= 0 && blockAt(tr.doc, to);
  if (left && right && from < to && quoteAt(tr.doc, from, to) === range.quote) {
    const first = left.node.attrs.id, last = right.node.attrs.id;
    if ((!identities.has(first) || lookup(first)) && (!identities.has(last) || lookup(last))) {
      return attached(range, from, to, first, last);
    }
  }
  const remembered = memory ?? [remember(tr.before, old.from), remember(tr.before, old.to)];
  const [start, end] = remembered;
  if (identities.size || retry) {
    const a = lookup(start.blockId), b = lookup(end.blockId);
    if (!a || !b) return { ...missing(range, a === void 0 || b === void 0), remembered };
    if (a.node.content.eq(start.content) && b.node.content.eq(end.content)) {
      const first = a.pos + start.offset, last = b.pos + end.offset;
      if (first < last && quoteAt(tr.doc, first, last) === range.quote) return attached(range, first, last, start.blockId, end.blockId);
    }
  }
  if (!left || !right) from = to = -1;
  return { status: "changed", range, from, to, remembered };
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
  commentChanges,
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
