// src/engine/proposals.ts
import { nodeToBlock } from "@blocknote/core";
import { closeHistory } from "@tiptap/pm/history";
import { EditorState } from "@tiptap/pm/state";
import {
  formatNoteBlockSegments,
  noteFormatSources,
  readNoteFormatPlan,
  readNoteFormatSources
} from "../auto-format.js";
import { checkChangedRanges, locateBlocks } from "../block-actions.js";
import { operationsDigest } from "./digest.js";
import { decodeNoteBlock, extractBlockBodyText } from "./document.js";
import { hasOnlyKeys, isPlainObject, NoteOperationError, NoteProposalError } from "./errors.js";
import {
  applyNoteOperations,
  assignIdsAndCollect,
  findOperationLedgerState,
  hasOperationBlocks,
  hasUnpairedSurrogate,
  isGraphemeBoundary,
  isValidId,
  textPlace,
  MAX_OPERATION_CHARS,
  MAX_OPERATIONS,
  measureJsonChars,
  OPERATION_META_KEY,
  validateAuthor,
  validateOperationsStatic
} from "./operations.js";
var MAX_PROPOSAL_ID_LENGTH = 160;
var MAX_PROPOSAL_SOURCES = 1e3;
var SOURCE_KEYS = /* @__PURE__ */ new Set(["id", "title", "url", "blockId"]);
var PROPOSAL_KEYS = /* @__PURE__ */ new Set(["version", "id", "author", "sources", "status", "hunks"]);
var HUNK_KEYS = /* @__PURE__ */ new Set(["id", "operation", "base", "needs", "open", "status"]);
var proposalSimCache = /* @__PURE__ */ new WeakMap();
var proposalRead = /* @__PURE__ */ new WeakMap();
function keepRead(from, to) {
  const read = proposalRead.get(from);
  if (read && to.status === "streaming") proposalRead.set(to, read);
  return to;
}
function isValidProposalId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_PROPOSAL_ID_LENGTH;
}
function hash53(input) {
  let h1 = 3735928559;
  let h2 = 1103547991;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ h1 >>> 16, 2246822507) ^ Math.imul(h2 ^ h2 >>> 13, 3266489909);
  h2 = Math.imul(h2 ^ h2 >>> 16, 2246822507) ^ Math.imul(h1 ^ h1 >>> 13, 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
function canonicalJson(value, node = false, attrsOf) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null, node)).join(",")}]`;
  const obj = value;
  const parts = [];
  for (const key of Object.keys(obj).sort()) {
    let item = obj[key];
    if (item === void 0) continue;
    if (attrsOf && typeof item === "string" && item && (key === "preservedProps" || attrsOf === "preservedStyles" && key === "stringValue" || (attrsOf === "unknownBlock" || attrsOf === "unknownInline") && key === "payload")) {
      try {
        item = canonicalJson(JSON.parse(item));
      } catch {
      }
    }
    parts.push(`${JSON.stringify(key)}:${canonicalJson(item, node, node && key === "attrs" && obj.type)}`);
  }
  return `{${parts.join(",")}}`;
}
function blockCanonicalData(node, includeChildren, includeId) {
  const body = node.firstChild;
  const out = {
    body: body ? { type: body.type.name, attrs: body.attrs, content: body.content.toJSON() ?? null } : null
  };
  const { id, ...attrs } = node.attrs;
  if (Object.keys(attrs).length) out.attrs = attrs;
  if (node.marks.length) out.containerMarks = node.marks.map((mark) => mark.toJSON());
  if (body?.marks.length) out.marks = body.marks.map((mark) => mark.toJSON());
  if (includeId) out.id = id ?? "";
  if (includeChildren && node.childCount > 1) {
    out.children = node.child(1).children.map((child) => blockCanonicalData(child, true, true));
  }
  return out;
}
function sameNoteBlock(a, b) {
  return a === b || canonicalJson(a.toJSON(), true) === canonicalJson(b.toJSON(), true);
}
function fingerprint(node, includeChildren, normalize = true) {
  return hash53(canonicalJson(blockCanonicalData(node, includeChildren, false), normalize));
}
function readFingerprint(op, block, later, normalize = true) {
  if (op.type !== "replaceText" || !op.cell) return fingerprint(block, includesChildren(op), normalize);
  const place = textPlace(block, op.cell);
  if (!place) return "";
  const [r, c] = op.cell, table = block.firstChild, row = table.child(r);
  const label = (y, x) => {
    let value = table.child(y).maybeChild(x)?.textContent ?? "";
    for (const { operation: edit } of later ?? []) {
      if (edit.type !== "replaceText" || edit.id !== op.id || edit.cell?.[0] !== y || edit.cell[1] !== x) continue;
      if (!value.startsWith(edit.text, edit.from)) return null;
      value = value.slice(0, edit.from) + edit.expect + value.slice(edit.from + edit.text.length);
    }
    return value;
  };
  const labels = [table.childCount, row.childCount, c ? label(r, 0) : "", r ? label(0, c) : ""];
  return `${hash53(canonicalJson(place.body.toJSON(), normalize))}.${hash53(canonicalJson(labels))}`;
}
var cellKey = (id, cell) => `${id}
${cell}`;
var includesChildren = (op) => op.type === "replace" || op.type === "remove" || op.type === "move";
var placeAnchor = (p) => "before" in p ? p.before : "after" in p ? p.after : "inside" in p ? p.inside : null;
function referencedIds(op) {
  const a = "place" in op ? placeAnchor(op.place) : null;
  return { readIds: "ids" in op ? [...new Set(op.ids)] : "id" in op ? [op.id] : [], anchorIds: a ? [a] : [] };
}
function invalidProposal(message, options) {
  throw new NoteProposalError("invalid-proposal", message, options);
}
function proposalAuthor(author) {
  try {
    return validateAuthor(author);
  } catch (cause) {
    invalidProposal("Invalid proposal author.", { cause });
  }
}
function validateSources(sources, counters) {
  if (sources === void 0) return [];
  if (!Array.isArray(sources)) invalidProposal("Invalid sources.");
  if (sources.length > MAX_PROPOSAL_SOURCES) {
    throw new NoteProposalError("too-large", `Proposal exceeds ${MAX_PROPOSAL_SOURCES} sources.`);
  }
  const out = sources.map((s, i) => {
    if (!isPlainObject(s) || !hasOnlyKeys(s, SOURCE_KEYS) || !isValidId(s.id) || s.title !== void 0 && typeof s.title !== "string" || s.url !== void 0 && typeof s.url !== "string" || s.blockId !== void 0 && !isValidId(s.blockId)) {
      invalidProposal(`Invalid source at index ${i}.`);
    }
    return { id: s.id, ...s.title !== void 0 ? { title: s.title } : {}, ...s.url !== void 0 ? { url: s.url } : {}, ...s.blockId !== void 0 ? { blockId: s.blockId } : {} };
  });
  const c = counters ?? { chars: 0 };
  measureJsonChars(out, c);
  if (c.chars > MAX_OPERATION_CHARS) {
    throw new NoteProposalError("too-large", `Proposal exceeds character limit (${MAX_OPERATION_CHARS}).`);
  }
  return out;
}
function validateOpsAsProposal(ops, counters) {
  try {
    validateOperationsStatic(ops, counters);
  } catch (err) {
    const code = err instanceof NoteOperationError && err.code === "too-large" ? "too-large" : "invalid-proposal";
    throw new NoteProposalError(code, err instanceof Error ? err.message : "Invalid operation.", { cause: err });
  }
}
function validateProposal(proposal, skipCachedOps = false) {
  if (!isPlainObject(proposal) || !hasOnlyKeys(proposal, PROPOSAL_KEYS) || proposal.version !== 1 || !isValidProposalId(proposal.id) || proposal.status !== "streaming" && proposal.status !== "ready" && proposal.status !== "cancelled" || !Array.isArray(proposal.hunks)) {
    invalidProposal("Invalid NoteProposal object.");
  }
  proposalAuthor(proposal.author);
  const counters = { blocks: 0, chars: 0 };
  validateSources(proposal.sources, counters);
  if (proposal.hunks.length > MAX_OPERATIONS) throw new NoteProposalError("too-large", `Proposal exceeds ${MAX_OPERATIONS} hunks.`);
  if (!skipCachedOps) {
    const seen = /* @__PURE__ */ new Set();
    const ops = [];
    for (let i = 0; i < proposal.hunks.length; i++) {
      const h = proposal.hunks[i];
      if (!isPlainObject(h) || !hasOnlyKeys(h, HUNK_KEYS) || !isValidId(h.id) || seen.has(h.id) || !isPlainObject(h.base) || !Object.values(h.base).every((v) => typeof v === "string") || !Array.isArray(h.needs) || !h.needs.every(isValidId) || typeof h.open !== "boolean" || h.status !== "pending" && h.status !== "accepted" && h.status !== "rejected") {
        invalidProposal(`Invalid hunk at index ${i}.`);
      }
      seen.add(h.id);
      ops[i] = h.operation;
    }
    validateOpsAsProposal(ops, counters);
  }
  return { proposal, counters };
}
function simulate(state, operation) {
  const result = applyNoteOperations(state, [operation]);
  return result.status === "applied" ? state.apply(result.transaction) : state;
}
function addSubtreeTouch(map, ancestorId, hunkId) {
  if (!ancestorId) return;
  let set = map.get(ancestorId);
  if (!set) {
    set = /* @__PURE__ */ new Set();
    map.set(ancestorId, set);
  }
  set.add(hunkId);
}
function markAncestors(matches, hunkId, subtreeTouchedBy, includeSelf = false) {
  for (const m of matches) {
    if (includeSelf && m.id) addSubtreeTouch(subtreeTouchedBy, m.id, hunkId);
    let parent = m.parentBlock;
    while (parent) {
      if (parent.id) addSubtreeTouch(subtreeTouchedBy, parent.id, hunkId);
      parent = parent.parentBlock;
    }
  }
}
function collectBlockIds(blocks, out) {
  for (const b of blocks) {
    if (isPlainObject(b) && typeof b.id === "string" && b.id) out.push(b.id);
    if (isPlainObject(b) && Array.isArray(b.children)) collectBlockIds(b.children, out);
  }
}
function recordTouched(op, hunkId, markTouch, subtreeTouchedBy, beforeMatches, docAfter) {
  const mark = (blocks) => {
    const ids = [];
    collectBlockIds(blocks, ids);
    for (const id of ids) markTouch(id);
  };
  if (op.type === "insert") {
    mark(op.blocks);
    const anchor = placeAnchor(op.place);
    if (anchor) {
      const targetMatches = beforeMatches.filter((m) => m.id === anchor);
      markAncestors(targetMatches, hunkId, subtreeTouchedBy, "inside" in op.place);
    }
  } else if (op.type === "replace") {
    markTouch(op.id);
    mark(op.blocks);
    markAncestors(beforeMatches, hunkId, subtreeTouchedBy, false);
  } else if (op.type === "update" || op.type === "replaceText") {
    if (op.type === "replaceText" && op.cell) {
      markTouch(cellKey(op.id, op.cell));
      addSubtreeTouch(subtreeTouchedBy, cellKey(op.id, ""), hunkId);
    } else markTouch(op.id);
    markAncestors(beforeMatches, hunkId, subtreeTouchedBy, false);
  } else {
    for (const id of op.ids) markTouch(id);
    markAncestors(beforeMatches, hunkId, subtreeTouchedBy, false);
    const anchor = op.type === "move" && placeAnchor(op.place);
    if (anchor && docAfter) {
      const destMatches = locateBlocks(docAfter, [anchor]);
      markAncestors(destMatches, hunkId, subtreeTouchedBy, "inside" in op.place);
    }
  }
}
function collectNeeds(op, getDirect, subtreeTouchedBy) {
  const { readIds, anchorIds } = referencedIds(op);
  const needsSet = /* @__PURE__ */ new Set();
  const ids = [...readIds, ...anchorIds];
  for (const id of ids) {
    for (const dep of getDirect(id)) needsSet.add(dep);
  }
  if (op.type === "replaceText" && op.cell) {
    const [r, c] = op.cell;
    for (const cell of [[r, c], [r, 0], [0, c]]) {
      for (const dep of getDirect(cellKey(op.id, cell))) needsSet.add(dep);
    }
  } else {
    for (const id of ids) {
      for (const dep of subtreeTouchedBy.get(cellKey(id, "")) ?? []) needsSet.add(dep);
    }
  }
  if (includesChildren(op)) {
    for (const id of readIds) {
      for (const dep of subtreeTouchedBy.get(id) ?? []) needsSet.add(dep);
    }
  }
  return Array.from(needsSet);
}
function acceptedNeedsForOperation(doc, earlierHunks, op) {
  const touchedBy = /* @__PURE__ */ new Map();
  const subtreeTouchedBy = /* @__PURE__ */ new Map();
  for (const h of earlierHunks) {
    if (h.status !== "accepted") continue;
    const { readIds, anchorIds } = referencedIds(h.operation);
    const createdIds = [];
    if (h.operation.type === "insert" || h.operation.type === "replace") collectBlockIds(h.operation.blocks, createdIds);
    const matches = locateBlocks(doc, [...readIds, ...anchorIds, ...createdIds]);
    recordTouched(h.operation, h.id, (key) => addSubtreeTouch(touchedBy, key, h.id), subtreeTouchedBy, matches, doc);
    if (h.operation.type === "insert" && createdIds.length) {
      const createdSet = new Set(createdIds);
      markAncestors(matches.filter((m) => createdSet.has(m.id)), h.id, subtreeTouchedBy, false);
    }
  }
  return collectNeeds(op, (key) => touchedBy.get(key) ?? [], subtreeTouchedBy);
}
function createNoteProposal(input) {
  if (!isPlainObject(input) || !isValidProposalId(input.id)) {
    invalidProposal("Invalid proposal id.");
  }
  const author = proposalAuthor(input.author);
  return {
    version: 1,
    id: input.id,
    author: { kind: author.kind, id: author.id, ...author.name !== void 0 ? { name: author.name } : {} },
    sources: validateSources(input.sources),
    status: "streaming",
    hunks: []
  };
}
function extendNoteProposal(proposal, doc, operations, options) {
  return extendProposal(proposal, doc, operations, options);
}
function extendProposal(proposal, doc, operations, options) {
  doc = proposalRead.get(proposal) ?? doc;
  const cached = proposalSimCache.get(proposal);
  const canReuseCache = Boolean(
    cached && !cached.consumed && Array.isArray(proposal.hunks) && proposal.hunks.length === cached.hunkCount
  );
  const { proposal: valid, counters: baseCounters } = validateProposal(proposal, canReuseCache);
  if (valid.status !== "streaming") throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is ${valid.status}.`);
  if (!Array.isArray(operations)) invalidProposal("Operations must be an array.");
  if (!operations.length) return valid;
  if (valid.hunks.length + operations.length > MAX_OPERATIONS) {
    throw new NoteProposalError("too-large", `Proposal exceeds ${MAX_OPERATIONS} hunks.`);
  }
  const counters = canReuseCache ? { ...cached.counters } : baseCounters;
  validateOpsAsProposal(operations, counters);
  let simState;
  let touchedBy;
  let subtreeTouchedBy;
  let existingIds;
  const caughtUp = canReuseCache ? addTails(cached, valid) : null;
  if (caughtUp) {
    cached.consumed = true;
    simState = caughtUp;
    touchedBy = cached.touchedBy;
    subtreeTouchedBy = cached.subtreeTouchedBy;
    existingIds = cached.existingIds;
  } else {
    simState = EditorState.create({ schema: doc.type.schema, doc });
    touchedBy = /* @__PURE__ */ new Map();
    subtreeTouchedBy = /* @__PURE__ */ new Map();
    existingIds = /* @__PURE__ */ new Set();
    for (const h of valid.hunks) {
      existingIds.add(h.id);
      if (h.status === "rejected") continue;
      const { readIds, anchorIds } = referencedIds(h.operation);
      const beforeMatches = locateBlocks(simState.doc, [...readIds, ...anchorIds]);
      try {
        simState = simulate(simState, h.operation);
        recordTouched(h.operation, h.id, (key) => touchedBy.set(key, h.id), subtreeTouchedBy, beforeMatches, simState.doc);
      } catch {
      }
    }
  }
  const nextHunks = [...valid.hunks];
  let seq = valid.hunks.length;
  const openFlag = Boolean(options?.open);
  for (let i = 0; i < operations.length; i++) {
    let hunkId = `h${++seq}`;
    while (existingIds.has(hunkId)) hunkId = `h${++seq}`;
    existingIds.add(hunkId);
    const rawOp = operations[i];
    let preparedOp = rawOp;
    if (rawOp.type === "insert" || rawOp.type === "replace") {
      let nestedSeq = 0;
      const prep = assignIdsAndCollect(
        rawOp.blocks,
        (idx) => `${valid.id}/${hunkId}/${idx}`,
        () => `${valid.id}/${hunkId}/n${nestedSeq++}`,
        rawOp.type === "replace" ? rawOp.id : void 0
      );
      preparedOp = { ...rawOp, blocks: prep.blocks };
    }
    const { readIds, anchorIds } = referencedIds(preparedOp);
    const locatedMatches = locateBlocks(simState.doc, [...readIds, ...anchorIds]);
    const byId = new Map(locatedMatches.map((m) => [m.id, m]));
    const base = /* @__PURE__ */ Object.create(null);
    for (const id of [...readIds, ...anchorIds]) {
      const found = byId.get(id);
      if (!found) throw new NoteOperationError("block-missing", `Block '${id}' not found.`, { index: i, blockId: id });
      const node = found.node;
      const anchor = anchorIds.includes(id);
      base[id] = anchor ? fingerprint(node, false) : readFingerprint(preparedOp, node);
      if (!anchor && options?.moveBase && options.moveBase[id] !== base[id] && options.moveBase[id] !== readFingerprint(preparedOp, node, void 0, false)) {
        throw new NoteOperationError("text-changed", "Moved block changed.");
      }
    }
    const needs = collectNeeds(preparedOp, (key) => {
      const dep = touchedBy.get(key);
      return dep ? [dep] : [];
    }, subtreeTouchedBy);
    simState = simulate(simState, preparedOp);
    recordTouched(preparedOp, hunkId, (key) => touchedBy.set(key, hunkId), subtreeTouchedBy, locatedMatches, simState.doc);
    nextHunks.push({ id: hunkId, operation: preparedOp, base: { ...base }, needs, open: openFlag, status: "pending" });
  }
  const nextProposal = { ...valid, hunks: nextHunks };
  proposalSimCache.set(nextProposal, {
    simState,
    touchedBy,
    subtreeTouchedBy,
    existingIds,
    hunkCount: nextHunks.length,
    counters,
    consumed: false,
    tails: /* @__PURE__ */ new Map()
  });
  proposalRead.set(nextProposal, doc);
  return nextProposal;
}
function addTails({ simState, tails, touchedBy }, proposal) {
  try {
    for (const [hunkId, text] of tails) {
      const { operation: op } = proposal.hunks.find((h) => h.id === hunkId);
      let next;
      if (op.type === "insert") next = { type: "replace", id: op.blocks.at(-1).id, blocks: [op.blocks.at(-1)] };
      else if (op.type === "replaceText") {
        const at = op.from + op.text.length - text.length;
        next = { ...op, from: at, to: at, expect: "", text };
      } else return null;
      if (touchedBy.get(op.type === "replaceText" && op.cell ? cellKey(op.id, op.cell) : next.id) !== hunkId) return null;
      simState = simulate(simState, next);
    }
    return simState;
  } catch {
    return null;
  }
}
function appendTextToBlock(block, chunk) {
  if (!isPlainObject(block)) return block;
  if (block.content === void 0) return { ...block, content: chunk };
  if (typeof block.content === "string") return { ...block, content: block.content + chunk };
  if (Array.isArray(block.content)) {
    const copy = block.content.slice();
    const last = copy[copy.length - 1];
    if (typeof last === "string") copy[copy.length - 1] = last + chunk;
    else if (isPlainObject(last) && last.type === "text" && typeof last.text === "string") copy[copy.length - 1] = { ...last, text: last.text + chunk };
    else copy.push({ type: "text", text: chunk, styles: {} });
    return { ...block, content: copy };
  }
  invalidProposal("Invalid stream target.");
}
function appendNoteProposalText(proposal, hunkId, text) {
  const { proposal: valid, counters } = validateProposal(proposal);
  if (valid.status !== "streaming") throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is ${valid.status}.`);
  if (typeof text !== "string") invalidProposal("Invalid text.");
  const index = valid.hunks.findIndex((h) => h.id === hunkId);
  if (index === -1) throw new NoteProposalError("hunk-missing", `Hunk '${hunkId}' not found.`);
  const hunk = valid.hunks[index];
  if (!hunk.open) throw new NoteProposalError("proposal-closed", `Hunk '${hunkId}' is closed.`);
  if (!text) return valid;
  if (counters.chars + text.length > MAX_OPERATION_CHARS) {
    throw new NoteProposalError("too-large", `Character limit (${MAX_OPERATION_CHARS}) exceeded.`);
  }
  let nextOp;
  const grown = { chars: text.length };
  if (hunk.operation.type === "insert") {
    const blocks = hunk.operation.blocks.slice(), last = blocks[blocks.length - 1], before = { chars: 0 };
    blocks[blocks.length - 1] = appendTextToBlock(last, text);
    measureJsonChars(last, before);
    grown.chars = -before.chars;
    measureJsonChars(blocks[blocks.length - 1], grown);
    nextOp = { ...hunk.operation, blocks };
  } else if (hunk.operation.type === "replaceText") {
    nextOp = { ...hunk.operation, text: hunk.operation.text + text };
  } else {
    invalidProposal("Invalid stream target.");
  }
  const nextHunks = valid.hunks.slice();
  nextHunks[index] = { ...hunk, operation: nextOp };
  const nextProposal = keepRead(valid, { ...valid, hunks: nextHunks }), cached = proposalSimCache.get(valid);
  if (cached && !cached.consumed) {
    cached.consumed = true;
    const { blocks, chars } = cached.counters;
    proposalSimCache.set(nextProposal, { ...cached, consumed: false, counters: { blocks, chars: chars + grown.chars }, tails: new Map(cached.tails).set(hunkId, (cached.tails.get(hunkId) ?? "") + text) });
  }
  return nextProposal;
}
function checkText(text, id) {
  if (typeof text === "string" && hasUnpairedSurrogate(text)) {
    invalidProposal(`Hunk '${id}' has an incomplete UTF-16 surrogate.`);
  }
}
function assertCleanSurrogates(blocks, id) {
  for (const raw of blocks) {
    if (!isPlainObject(raw)) continue;
    if (Array.isArray(raw.content)) {
      for (const item of raw.content) checkText(isPlainObject(item) ? item.text : item, id);
    } else checkText(raw.content, id);
    if (Array.isArray(raw.children)) assertCleanSurrogates(raw.children, id);
  }
}
function finishNoteProposal(proposal, status = "ready") {
  const { proposal: valid } = validateProposal(proposal);
  if (status !== "ready" && status !== "cancelled") invalidProposal("Invalid status.");
  if (valid.status === "cancelled" && status === "ready") throw new NoteProposalError("proposal-closed", "Proposal cancelled.");
  if (status === "ready") {
    for (const h of valid.hunks) {
      if (h.operation.type === "replaceText") checkText(h.operation.text, h.id);
      if (h.operation.type === "insert" || h.operation.type === "replace") assertCleanSurrogates(h.operation.blocks, h.id);
    }
  }
  return { ...valid, status, hunks: valid.hunks.map((h) => h.open ? { ...h, open: false } : h) };
}
function alreadyContainsReplacement(text, first, expect, replacement) {
  if (!replacement || replacement === expect) return false;
  let pos = replacement.indexOf(expect);
  while (pos !== -1) {
    const start = first - pos;
    if (start >= 0 && text.startsWith(replacement, start)) return true;
    pos = replacement.indexOf(expect, pos + 1);
  }
  return false;
}
function evaluateHunk(doc, hunk, acceptedIds, later, approval, expected) {
  for (const needed of hunk.needs) {
    if (!acceptedIds.has(needed)) return { ready: false, conflict: { hunkId: hunk.id, blockId: null, reason: "needs-hunk" } };
  }
  const { readIds, anchorIds } = referencedIds(hunk.operation);
  const ids = [...readIds, ...anchorIds];
  const byId = new Map(locateBlocks(doc, ids).map((m) => [m.id, m.node]));
  let effectiveOp = hunk.operation;
  for (const blockId of ids) {
    const found = byId.get(blockId);
    if (!found) return { ready: false, conflict: { hunkId: hunk.id, blockId, reason: "block-missing" } };
    const expectedFp = Object.hasOwn(hunk.base, blockId) && hunk.base[blockId].split(":")[0];
    const anchor = anchorIds.includes(blockId);
    if (anchor && !approval && expectedFp) continue;
    const cell = hunk.operation.type === "replaceText" && hunk.operation.cell;
    const live = cell && readFingerprint(hunk.operation, found);
    const restored = live && expectedFp && live.split(".")[1] === expectedFp.split(".")[1];
    const current = (normalize) => anchor ? fingerprint(found, false, normalize) : readFingerprint(hunk.operation, found, restored ? void 0 : later, normalize);
    const now = restored ? live : current(true);
    const matches = expectedFp && (now === expectedFp || current(false) === expectedFp);
    if (approval && expectedFp && cell) {
      const reviewed = approval.was.get(blockId)?.node;
      if (matches && restored && reviewed && readFingerprint(hunk.operation, reviewed) === live) continue;
      if (matches && expected?.some((state) => {
        const table = locateBlocks(state.doc, [blockId])[0]?.node;
        return table && readFingerprint(hunk.operation, table, restored ? later : void 0) === live;
      })) continue;
    } else if (matches) {
      if (!approval || hunk.needs.length) continue;
      const original = approval.was.get(blockId)?.node;
      const initial = approval.is.get(blockId)?.node;
      const subtree = !anchor && includesChildren(hunk.operation);
      if (original && initial && fingerprint(original, subtree) === fingerprint(initial, subtree)) continue;
    }
    if (expectedFp && !approval && hunk.operation.type === "replaceText" && blockId === hunk.operation.id) {
      const body = textPlace(found, hunk.operation.cell)?.body;
      const isSameCell = !hunk.operation.cell || now.split(".")[1] === expectedFp.split(".")[1];
      if (body && isSameCell && hunk.operation.expect.length > 0) {
        const text = extractBlockBodyText(body);
        const first = text.indexOf(hunk.operation.expect);
        const end = first + hunk.operation.expect.length;
        if (first >= 0 && text.indexOf(hunk.operation.expect, first + 1) === -1 && isGraphemeBoundary(text, first) && isGraphemeBoundary(text, end) && !alreadyContainsReplacement(text, first, hunk.operation.expect, hunk.operation.text)) {
          effectiveOp = { ...hunk.operation, from: first, to: end };
          continue;
        }
      }
      return { ready: false, conflict: { hunkId: hunk.id, blockId, reason: "text-changed" } };
    }
    return { ready: false, conflict: { hunkId: hunk.id, blockId, reason: "block-changed" } };
  }
  return { ready: true, operation: effectiveOp };
}
function errorToConflict(err, hunkId) {
  const blockId = err instanceof NoteOperationError ? err.blockId : null;
  const reason = err instanceof NoteOperationError && err.code === "block-missing" ? "block-missing" : err instanceof NoteOperationError && err.code === "text-changed" ? "text-changed" : "block-changed";
  return { hunkId, blockId, reason };
}
function selectHunks(proposal, hunkIds) {
  if (hunkIds === void 0) return proposal.hunks.filter((h) => h.status === "pending");
  if (!Array.isArray(hunkIds)) invalidProposal("Invalid hunk ids.");
  const chosen = new Set(hunkIds), unknown = new Set(chosen);
  for (const h of proposal.hunks) unknown.delete(h.id);
  for (const id of unknown) throw new NoteProposalError("hunk-missing", `Hunk '${String(id)}' not found.`);
  return proposal.hunks.filter((h) => chosen.has(h.id));
}
function checkNoteProposal(doc, proposal) {
  return acceptProposal(EditorState.create({ doc }), proposal, void 0, void 0, "check").conflicts;
}
function previewNoteProposal(state, proposal, hunkIds) {
  const { transaction, conflicts } = acceptProposal(EditorState.create({ doc: state.doc }), proposal, hunkIds, void 0, "preview");
  return { doc: transaction?.doc ?? state.doc, conflicts };
}
function acceptProposal(state, proposal, hunkIds, approval, simulation) {
  const { proposal: valid } = validateProposal(proposal);
  const targets = new Set(selectHunks(valid, hunkIds));
  if (!simulation) {
    if (valid.status === "cancelled") throw new NoteProposalError("proposal-closed", "Proposal cancelled.");
    for (const h of targets) {
      if (h.open) throw new NoteProposalError("proposal-closed", `Hunk '${h.id}' is open. Call finishNoteProposal first.`);
    }
  }
  const ledger = findOperationLedgerState(state);
  const refused = [];
  const digests = {};
  const acceptedSet = /* @__PURE__ */ new Set();
  const read = approval?.read;
  const verify = ledger?.judge ?? ledger?.approvalJudge;
  const judge = read ? verify : ledger?.judge;
  const proof = (h) => hash53(canonicalJson([valid.id, h.id, h.operation]));
  const recorded = (h) => h.status === "accepted" && h.base[""] === proof(h);
  const byId = new Map(valid.hunks.map((h) => [h.id, h]));
  const checked = /* @__PURE__ */ new Set();
  const isVerified = (id) => {
    if (checked.has(id)) return acceptedSet.has(id);
    checked.add(id);
    const h = byId.get(id), key = `${valid.id}/${id}`;
    if (!h || !h.needs.every(isVerified)) return false;
    const verdict = ledger?.has(key) ? verify?.(key, [h.operation], state.doc) : void 0;
    if (!verdict || verdict.status === "unknown" && verdict.reason === "legacy-id-only") {
      if (!read && judge || !recorded(h)) return false;
    } else if (verdict.status !== "duplicate") return false;
    acceptedSet.add(id);
    return true;
  };
  for (const h of valid.hunks) isVerified(h.id);
  const proven = new Set(acceptedSet);
  if (!read && !judge) for (const h of valid.hunks) {
    if (h.status === "accepted" || ledger?.has(`${valid.id}/${h.id}`)) acceptedSet.add(h.id);
  }
  const baseline = read && [...targets].some((h) => h.operation.type === "replaceText" && h.operation.cell) ? EditorState.create({ doc: read }) : void 0;
  let expected = baseline ? [baseline] : [];
  function advance(operation) {
    expected = expected.flatMap((state2) => {
      try {
        return [simulate(state2, operation)];
      } catch {
        return [];
      }
    });
  }
  const later = valid.hunks.filter((h) => proven.has(h.id)).reverse();
  if (baseline && proven.size) {
    for (const h of valid.hunks) if (proven.has(h.id)) {
      const op = h.operation;
      if (op.type === "replaceText" && op.cell) {
        const table = locateBlocks(expected[0].doc, [op.id])[0]?.node;
        if (table && readFingerprint(op, table).split(".")[0] !== h.base[op.id]?.split(".")[0]) continue;
      }
      try {
        expected[0] = simulate(expected[0], op);
      } catch {
      }
    }
    if (!expected[0]?.doc.eq(baseline.doc)) expected.push(baseline);
  }
  const tr = closeHistory(state.tr).setTime(0);
  const acceptedNow = [];
  const markDone = new Set(proven);
  const conflicts = [];
  for (const hunk of valid.hunks) {
    if (later.at(-1) === hunk) later.pop();
    if (!targets.has(hunk)) continue;
    const opId = `${valid.id}/${hunk.id}`;
    if (hunk.status === "rejected" || simulation === "preview" && valid.status === "cancelled") continue;
    const insertsBlocks = hunk.operation.type === "insert" || hunk.operation.type === "replace";
    if (read && hunk.status === "accepted" && acceptedSet.has(hunk.id)) continue;
    if (hunk.status === "pending" && judge && hunk.needs.some((dep) => !acceptedSet.has(dep))) {
      conflicts.push({ hunkId: hunk.id, blockId: null, reason: "needs-hunk" });
      continue;
    }
    const verdict = judge?.(opId, [hunk.operation], tr.doc);
    if (verdict?.status === "conflict" || verdict?.status === "unknown") {
      refused.push({ hunkId: hunk.id, ...verdict });
      continue;
    }
    if (hunk.status === "accepted") {
      if (read) conflicts.push({ hunkId: hunk.id, blockId: null, reason: "block-changed" });
      continue;
    }
    if (verdict ? verdict.status === "duplicate" : ledger?.has(opId) || !read && !simulation && insertsBlocks && hasOperationBlocks(tr.doc, opId)) {
      markDone.add(hunk.id);
      acceptedSet.add(hunk.id);
      continue;
    }
    const cleanHunk = verdict?.status === "new" ? { ...hunk, operation: verdict.operations[0] } : hunk;
    if (read && !judge && insertsBlocks && hasOperationBlocks(tr.doc, opId)) {
      conflicts.push({ hunkId: hunk.id, blockId: "id" in hunk.operation ? hunk.operation.id : null, reason: "block-changed" });
      continue;
    }
    const ev = evaluateHunk(tr.doc, cleanHunk, acceptedSet, later, approval, expected);
    if (!ev.ready) {
      conflicts.push(ev.conflict);
      continue;
    }
    try {
      if (verdict?.status === "new") digests[opId] = verdict.digest;
      else if (ledger?.approvalJudge) digests[opId] = operationsDigest([hunk.operation]);
      const applied = applyNoteOperations(EditorState.create({ schema: state.schema, doc: tr.doc }), [ev.operation]);
      if (applied.status === "applied") {
        for (const step of applied.transaction.steps) tr.step(step);
      }
      markDone.add(hunk.id);
      proven.add(hunk.id);
      advance(ev.operation);
      acceptedNow.push(hunk.id);
      acceptedSet.add(hunk.id);
    } catch (err) {
      conflicts.push(errorToConflict(err, hunk.id));
    }
  }
  const nextProposal = markDone.size ? keepRead(valid, { ...valid, hunks: valid.hunks.map((h) => {
    if (!markDone.has(h.id) || h.status !== "pending") return h;
    return { ...h, status: "accepted", base: proven.has(h.id) ? { ...h.base, "": proof(h) } : h.base };
  }) }) : valid;
  const result = { proposal: nextProposal, accepted: acceptedNow, conflicts, ...judge ? { refused } : {} };
  if (!acceptedNow.length || !tr.docChanged) return { transaction: null, ...result };
  if (simulation) return { transaction: tr, ...result };
  checkChangedRanges(tr);
  const opIds = acceptedNow.map((id) => `${valid.id}/${id}`);
  tr.setMeta(OPERATION_META_KEY, {
    operationId: opIds[0],
    ...opIds.length > 1 ? { operationIds: opIds } : {},
    ...ledger ? { digests } : {},
    author: valid.author
  });
  return { transaction: tr, ...result };
}
function acceptNoteProposal(state, proposal, hunkIds) {
  return acceptProposal(state, proposal, hunkIds);
}
function placeBlocks(node, parent = "", out = /* @__PURE__ */ new Map()) {
  node.forEach((child) => {
    const { id } = child.attrs, seen = out.get(id);
    if (seen) seen.twice = true;
    else if (id) out.set(id, { id, node: child, parent, at: out.size });
    if (!child.isTextblock) placeBlocks(child, id || parent, out);
  });
  return out;
}
function applyApprovedNoteProposal(state, read, proposal, hunkIds) {
  const { proposal: valid } = validateProposal(proposal);
  const was = placeBlocks(read), is = placeBlocks(state.doc);
  const runs = /* @__PURE__ */ new Map();
  for (const { id, parent } of was.values()) {
    const now = is.get(id);
    if (now?.parent !== parent) continue;
    const run = runs.get(parent) ?? [];
    let from = 0, to = run.length;
    while (from < to) {
      const mid = from + to >> 1;
      if (run[mid].at < now.at) from = mid + 1;
      else to = mid;
    }
    now.before = run[from - 1];
    run[from] = now;
    runs.set(parent, run);
  }
  for (const run of runs.values()) for (let block = run.at(-1); block; block = block.before) block.stays = true;
  const stopped = /* @__PURE__ */ new Map();
  const targets = selectHunks(valid, hunkIds).filter((h) => h.status !== "rejected");
  for (const hunk of targets) {
    const { id: hunkId, operation, base } = hunk;
    for (const blockId of Object.keys(base)) {
      const now = is.get(blockId);
      const old = was.get(blockId);
      const subtree = includesChildren(operation) && !("place" in operation && placeAnchor(operation.place) === blockId);
      let twice = now?.twice || old?.twice;
      if (subtree) now?.node.descendants((node) => {
        twice ||= is.get(node.attrs.id)?.twice;
      });
      if (twice) {
        stopped.set(hunkId, { hunkId, blockId, outcome: "changed" });
        break;
      }
    }
  }
  const result = acceptProposal(state, valid, targets.map((h) => h.id).filter((id) => !stopped.has(id)), { read, was, is });
  return {
    ...result,
    outcomes: targets.map(({ id: hunkId, base }) => {
      const conflict = result.conflicts.find((c) => c.hunkId === hunkId), ids = Object.keys(base).filter(Boolean);
      const moved = ids.find((id) => was.has(id) && !is.get(id)?.stays);
      const blockId = conflict ? conflict.blockId : moved ?? ids[0] ?? null;
      return stopped.get(hunkId) ?? {
        hunkId,
        blockId,
        outcome: conflict ? conflict.reason !== "block-missing" ? "changed" : "deleted" : result.refused?.some((r) => r.hunkId === hunkId) ? "changed" : !result.accepted.includes(hunkId) ? "duplicate" : moved ? "moved" : "applied"
      };
    })
  };
}
function rejectNoteProposal(proposal, hunkIds) {
  const { proposal: valid } = validateProposal(proposal);
  const rejectSet = new Set(selectHunks(valid, hunkIds).filter((h) => h.status === "pending").map((h) => h.id));
  if (!rejectSet.size) return valid;
  return keepRead(valid, { ...valid, hunks: valid.hunks.map((h) => rejectSet.has(h.id) ? { ...h, status: "rejected" } : h) });
}
function createNoteFormatProposal(doc, plan, input) {
  const base = createNoteProposal(input);
  let checked;
  try {
    checked = readNoteFormatPlan(plan, readNoteFormatSources(noteFormatSources(doc)));
  } catch (cause) {
    invalidProposal(cause instanceof Error ? cause.message : "Invalid format plan.", { cause });
  }
  const byId = new Map(locateBlocks(doc, checked.blocks.map((b) => b.id)).map((m) => [m.id, m.node]));
  const ops = [];
  let seq = 0;
  for (const entry of checked.blocks) {
    const node = byId.get(entry.id);
    if (!node) continue;
    const nextNodes = formatNoteBlockSegments(doc.type.schema, node, entry.segments, () => `${base.id}/fmt/${++seq}`);
    if (nextNodes.length === 1 && sameNoteBlock(nextNodes[0], node)) continue;
    ops.push({
      type: "replace",
      id: entry.id,
      blocks: nextNodes.map((n) => decodeNoteBlock(nodeToBlock(n, doc)))
      // eslint-disable-line @typescript-eslint/no-explicit-any
    });
  }
  return finishNoteProposal(ops.length ? extendNoteProposal(base, doc, ops) : base, "ready");
}
export {
  acceptNoteProposal,
  acceptedNeedsForOperation,
  appendNoteProposalText,
  applyApprovedNoteProposal,
  checkNoteProposal,
  createNoteFormatProposal,
  createNoteProposal,
  extendNoteProposal,
  extendProposal,
  finishNoteProposal,
  previewNoteProposal,
  rejectNoteProposal,
  sameNoteBlock,
  validateProposal
};
