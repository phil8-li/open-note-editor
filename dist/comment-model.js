// src/comment-model.ts
import { isHistoryTransaction } from "@tiptap/pm/history";
import { AttrStep } from "@tiptap/pm/transform";
import { sha256 } from "./engine/digest.js";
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
var fingerprints = /* @__PURE__ */ new WeakMap();
function fingerprint(a, b) {
  let ends = fingerprints.get(a.node);
  if (!ends) fingerprints.set(a.node, ends = /* @__PURE__ */ new WeakMap());
  let hash = ends.get(b.node);
  if (!hash) {
    const text = a.pos === b.pos ? body(a) : body(a) + "\n" + body(b);
    hash = Array.from(sha256(text).subarray(0, 4), (word) => word.toString(16).padStart(8, "0")).join("");
    ends.set(b.node, hash);
  }
  return hash;
}
function commentRange(doc, from, to) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= to || to > doc.content.size) return null;
  const a = blockAt(doc, from), b = blockAt(doc, to);
  if (!a || !b) return null;
  const quote = quoteAt(doc, from, to);
  if (!quote) return null;
  return { version: 1, start: point(a, from), end: point(b, to), quote, fingerprint: fingerprint(a, b) };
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
var equalRange = (a, b) => a === b || !!a && !!b && a.version === 1 && b.version === 1 && a.fingerprint === b.fingerprint && a.detached === b.detached && a.quote === b.quote && a.start.blockId === b.start.blockId && a.start.offset === b.start.offset && a.end.blockId === b.end.blockId && a.end.offset === b.end.offset;
function locateComment(doc, range, lookup = commentLookup(doc)) {
  if (!range || range.detached) return missing(range, true);
  if (range.version !== 1) return missing(range, false);
  const { start, end } = range;
  const a = lookup(start.blockId), b = lookup(end.blockId);
  if (!a || !b) return missing(range, a === void 0 || b === void 0);
  const from = a.pos + start.offset, to = b.pos + end.offset;
  return equalRange(range, commentRange(doc, from, to)) ? attached(range, from, to) : missing(range, false);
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
  const origin = tr.getMeta("appendedTransaction") ?? tr;
  const collaborativeUndo = origin.getMeta("y-sync$")?.isUndoRedoOperation === true;
  const history = isHistoryTransaction(origin) || collaborativeUndo;
  const replaced = from <= 1 && to >= tr.before.content.size - 1;
  return { from, to, identities, edited, history, replaced, collaborativeUndo, before: commentLookup(tr.before), delta: tr.doc.content.size - tr.before.content.size, lookup: commentLookup(tr.doc) };
}
function remember(doc, pos) {
  const block = blockAt(doc, pos);
  return { ...point(block, pos), content: block.node.content };
}
function mapComment(old, tr, change = commentChanges(tr)) {
  const { range, remembered: memory, status } = old;
  if (!range || !tr.docChanged || range.version !== 1) return old;
  const { identities, lookup, history, delta } = change;
  if (!memory && status !== "attached") return change.replaced ? locateComment(tr.doc, range, lookup) : old;
  if (status === "detached" && memory) {
    if (!history || memory.some((p) => p.removed && (!identities.has(p.blockId) || change.before(p.blockId) !== void 0 || !change.collaborativeUndo && lookup(p.blockId)?.node.content !== p.content))) return old;
  }
  const first = old.moved?.[0] ?? range.start.blockId, last = old.moved?.[1] ?? range.end.blockId;
  if (!memory && !identities.has(first) && !identities.has(last)) {
    if (old.to < change.from) return old;
    if (old.from > change.to) return delta ? { ...old, from: old.from + delta, to: old.to + delta } : old;
  }
  function mappedId(pos, previous, id) {
    const next = blockAt(tr.doc, pos)?.node.attrs.id;
    if (!next || identities.has(next) && !lookup(next)) return;
    if (next === id || lookup(id)) return next;
    const before = blockAt(tr.before, previous);
    if (before && tr.mapping.mapResult(before.pos - 1).deletedAcross) return next;
  }
  const side = memory ? -1 : 1;
  const from = old.from < 0 ? -1 : tr.mapping.map(old.from, side);
  const to = old.to < 0 ? -1 : tr.mapping.map(old.to, -side);
  const recover = !memory || history && (old.from < 0 || old.from <= change.to && old.to >= change.from);
  if (recover && from >= 0 && from < to && quoteAt(tr.doc, from, to) === range.quote) {
    const a = mappedId(from, old.from, first), b = mappedId(to, old.to, last);
    if (a && b) return attached(range, from, to, a, b);
  }
  const remembered = memory ?? [remember(tr.before, old.from), remember(tr.before, old.to)];
  const [start, end] = remembered;
  if (remembered.some((p) => identities.has(p.blockId) || recover && change.edited.get(p.blockId)?.content.eq(p.content))) {
    const a = lookup(start.blockId), b = lookup(end.blockId);
    if (!a || !b) return {
      ...missing(range, a === void 0 || b === void 0),
      remembered: [a === void 0 ? { ...start, removed: true } : start, b === void 0 ? { ...end, removed: true } : end]
    };
    const same = (now, was) => now.node.content.eq(was.content) || !memory && !!now.node.firstChild?.isTextblock && !!was.content.firstChild?.isTextblock && now.node.firstChild.content.eq(was.content.firstChild.content);
    if (recover && same(a, start) && same(b, end)) {
      const left = a.pos + start.offset, right = b.pos + end.offset;
      if (left < right && quoteAt(tr.doc, left, right) === range.quote) return attached(range, left, right, start.blockId, end.blockId);
    }
  }
  return { status: status === "detached" ? status : "changed", range, from, to, remembered };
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
  equalRange,
  innermostComment,
  insertCommentMention,
  layoutCommentCards,
  locateComment,
  mapComment
};
