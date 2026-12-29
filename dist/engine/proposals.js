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
  MAX_INSERTED_BLOCKS,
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
function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => v === void 0 ? "null" : canonicalJson(v)).join(",")}]`;
  const obj = value;
  const parts = [];
  for (const key of Object.keys(obj).sort()) {
    if (obj[key] !== void 0) parts.push(`${JSON.stringify(key)}:${canonicalJson(obj[key])}`);
  }
  return `{${parts.join(",")}}`;
}
function blockCanonicalData(node, includeChildren, includeId) {
  const body = node.firstChild;
  const out = {
    body: body ? { type: body.type.name, attrs: body.attrs, content: body.content.toJSON() ?? null } : null
  };
  if (includeId) out.id = node.attrs.id ?? "";
  if (includeChildren && node.childCount > 1) {
    const children = [];
    for (let i = 1; i < node.childCount; i++) {
      const g = node.child(i);
      if (g.type.name === "blockGroup") g.forEach((c) => children.push(blockCanonicalData(c, true, true)));
    }
    if (children.length) out.children = children;
  }
  return out;
}
function fingerprint(node, includeChildren) {
  return hash53(canonicalJson(blockCanonicalData(node, includeChildren, false)));
}
function readFingerprint(op, block) {
  if (op.type !== "replaceText" || !op.cell) return fingerprint(block, includesChildren(op));
  const place = textPlace(block, op.cell);
  if (!place) return "";
  const [r, c] = op.cell, table = block.firstChild, row = table.child(r);
  const labels = [table.childCount, row.childCount, c ? row.firstChild.textContent : "", r ? table.firstChild.maybeChild(c)?.textContent ?? "" : ""];
  return `${hash53(canonicalJson(place.body.toJSON()))}.${hash53(JSON.stringify(labels))}`;
}
var cellKey = (id, cell) => `${id}
${cell}`;
var includesChildren = (op) => op.type === "replace" || op.type === "remove" || op.type === "move";
var placeAnchor = (p) => "before" in p ? p.before : "after" in p ? p.after : "inside" in p ? p.inside : null;
function referencedIds(op) {
  if (op.type === "insert") {
    const a = placeAnchor(op.place);
    return { readIds: [], anchorIds: a ? [a] : [] };
  }
  if (op.type === "remove") return { readIds: Array.from(new Set(op.ids)), anchorIds: [] };
  if (op.type === "move") {
    const a = placeAnchor(op.place);
    return { readIds: Array.from(new Set(op.ids)), anchorIds: a ? [a] : [] };
  }
  return { readIds: [op.id], anchorIds: [] };
}
function validateSources(sources, counters) {
  if (sources === void 0) return [];
  if (!Array.isArray(sources)) throw new NoteProposalError("invalid-proposal", "Proposal sources must be an array.");
  if (sources.length > MAX_PROPOSAL_SOURCES) {
    throw new NoteProposalError("too-large", `Proposal exceeds ${MAX_PROPOSAL_SOURCES} sources.`);
  }
  const out = sources.map((s, i) => {
    if (!isPlainObject(s) || !hasOnlyKeys(s, SOURCE_KEYS) || !isValidId(s.id) || s.title !== void 0 && typeof s.title !== "string" || s.url !== void 0 && typeof s.url !== "string" || s.blockId !== void 0 && !isValidId(s.blockId)) {
      throw new NoteProposalError("invalid-proposal", `Invalid source at index ${i}.`);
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
    if (err instanceof NoteOperationError && err.code === "too-large") {
      throw new NoteProposalError("too-large", err.message, { cause: err });
    }
    throw new NoteProposalError("invalid-proposal", err instanceof Error ? err.message : "Invalid operation.", { cause: err });
  }
  if (counters.blocks > MAX_INSERTED_BLOCKS || counters.chars > MAX_OPERATION_CHARS) {
    throw new NoteProposalError("too-large", "Proposal exceeds block or character limit.");
  }
}
function validateProposal(proposal, skipCachedOps = false) {
  if (!isPlainObject(proposal) || !hasOnlyKeys(proposal, PROPOSAL_KEYS) || proposal.version !== 1 || !isValidProposalId(proposal.id) || proposal.status !== "streaming" && proposal.status !== "ready" && proposal.status !== "cancelled" || !Array.isArray(proposal.hunks)) {
    throw new NoteProposalError("invalid-proposal", "Invalid NoteProposal object.");
  }
  try {
    validateAuthor(proposal.author);
  } catch (cause) {
    throw new NoteProposalError("invalid-proposal", "Invalid proposal author.", { cause });
  }
  const counters = { blocks: 0, chars: 0 };
  validateSources(proposal.sources, counters);
  if (proposal.hunks.length > MAX_OPERATIONS) throw new NoteProposalError("too-large", `Proposal exceeds ${MAX_OPERATIONS} hunks.`);
  if (!skipCachedOps) {
    const ops = new Array(proposal.hunks.length);
    for (let i = 0; i < proposal.hunks.length; i++) {
      const h = proposal.hunks[i];
      if (!isPlainObject(h) || !hasOnlyKeys(h, HUNK_KEYS) || !isValidId(h.id) || !isPlainObject(h.base) || !Object.values(h.base).every((v) => typeof v === "string") || !Array.isArray(h.needs) || !h.needs.every(isValidId) || typeof h.open !== "boolean" || h.status !== "pending" && h.status !== "accepted" && h.status !== "rejected") {
        throw new NoteProposalError("invalid-proposal", `Invalid hunk at index ${i}.`);
      }
      ops[i] = h.operation;
    }
    validateOpsAsProposal(ops, counters);
  }
  return { proposal, counters };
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
  } else if (op.type === "remove") {
    for (const id of op.ids) markTouch(id);
    markAncestors(beforeMatches, hunkId, subtreeTouchedBy, false);
  } else {
    for (const id of op.ids) markTouch(id);
    markAncestors(beforeMatches, hunkId, subtreeTouchedBy, false);
    const anchor = placeAnchor(op.place);
    if (anchor && docAfter) {
      const destMatches = locateBlocks(docAfter, [anchor]);
      markAncestors(destMatches, hunkId, subtreeTouchedBy, "inside" in op.place);
    }
  }
}
function collectNeeds(op, getDirect, subtreeTouchedBy) {
  const { readIds, anchorIds } = referencedIds(op);
  const needsSet = /* @__PURE__ */ new Set();
  for (const id of /* @__PURE__ */ new Set([...readIds, ...anchorIds])) {
    for (const dep of getDirect(id)) needsSet.add(dep);
  }
  if (op.type === "replaceText" && op.cell) {
    const [r, c] = op.cell;
    for (const cell of [[r, c], [r, 0], [0, c]]) {
      for (const dep of getDirect(cellKey(op.id, cell))) needsSet.add(dep);
    }
  } else {
    for (const id of readIds) {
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
    throw new NoteProposalError("invalid-proposal", `Invalid proposal id: use 1..${MAX_PROPOSAL_ID_LENGTH} characters.`);
  }
  let author;
  try {
    author = validateAuthor(input.author);
  } catch (cause) {
    throw new NoteProposalError("invalid-proposal", "Invalid proposal author.", { cause });
  }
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
  const cached = isPlainObject(proposal) ? proposalSimCache.get(proposal) : void 0;
  const canReuseCache = Boolean(
    cached && !cached.consumed && cached.doc === doc && Array.isArray(proposal.hunks) && proposal.hunks.length === cached.hunkCount
  );
  const { proposal: valid, counters: baseCounters } = validateProposal(proposal, canReuseCache);
  if (valid.status !== "streaming") throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is ${valid.status}.`);
  if (!Array.isArray(operations)) throw new NoteProposalError("invalid-proposal", "Operations must be an array.");
  if (!operations.length) return valid;
  if (valid.hunks.length + operations.length > MAX_OPERATIONS) {
    throw new NoteProposalError("too-large", `Proposal exceeds ${MAX_OPERATIONS} hunks.`);
  }
  const counters = canReuseCache ? { blocks: cached.counters.blocks, chars: cached.counters.chars } : baseCounters;
  validateOpsAsProposal(operations, counters);
  let simState;
  let touchedBy;
  let subtreeTouchedBy;
  let existingIds;
  const read = proposalRead.get(valid) ?? doc;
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
      if (h.status !== "pending") continue;
      const { readIds, anchorIds } = referencedIds(h.operation);
      const beforeMatches = locateBlocks(simState.doc, [...readIds, ...anchorIds]);
      try {
        const applied = applyNoteOperations(simState, [h.operation]);
        if (applied.status === "applied") simState = simState.apply(applied.transaction);
        recordTouched(h.operation, h.id, (key) => touchedBy.set(key, h.id), subtreeTouchedBy, beforeMatches, simState.doc);
      } catch {
      }
    }
  }
  const changedByHunks = new Set(doc === read ? [] : valid.hunks.filter((h) => h.status === "accepted").flatMap((h) => referencedIds(h.operation).readIds));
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
      preparedOp = rawOp.type === "insert" ? { type: "insert", place: rawOp.place, blocks: prep.blocks } : { type: "replace", id: rawOp.id, blocks: prep.blocks };
    }
    const { readIds, anchorIds } = referencedIds(preparedOp);
    const locatedMatches = locateBlocks(simState.doc, [...readIds, ...anchorIds]);
    const byId = new Map(locatedMatches.map((m) => [m.id, m]));
    const base = {};
    const withChildren = includesChildren(preparedOp);
    for (const id of readIds) {
      const found = byId.get(id);
      if (!found) throw new NoteOperationError("block-missing", `Block '${id}' not found.`, { index: i, blockId: id });
      const first = doc === read || changedByHunks.has(id) || touchedBy.has(id) || subtreeTouchedBy.has(id) || subtreeTouchedBy.has(cellKey(id, "")) ? void 0 : locateBlocks(read, [id])[0];
      base[id] = readFingerprint(preparedOp, (first ?? found).node);
    }
    for (const id of anchorIds) {
      if (!byId.has(id)) throw new NoteOperationError("block-missing", `Anchor '${id}' not found.`, { index: i, blockId: id });
      if (!(id in base)) base[id] = "";
    }
    const needs = collectNeeds(preparedOp, (key) => {
      const dep = touchedBy.get(key);
      return dep ? [dep] : [];
    }, subtreeTouchedBy);
    const simResult = applyNoteOperations(simState, [preparedOp]);
    if (simResult.status === "applied") simState = simState.apply(simResult.transaction);
    recordTouched(preparedOp, hunkId, (key) => touchedBy.set(key, hunkId), subtreeTouchedBy, locatedMatches, simState.doc);
    nextHunks.push({ id: hunkId, operation: preparedOp, base, needs, open: openFlag, status: "pending" });
  }
  const nextProposal = { ...valid, hunks: nextHunks };
  proposalSimCache.set(nextProposal, {
    doc,
    simState,
    touchedBy,
    subtreeTouchedBy,
    existingIds,
    hunkCount: nextHunks.length,
    counters,
    consumed: false,
    tails: /* @__PURE__ */ new Map()
  });
  proposalRead.set(nextProposal, read);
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
      const applied = applyNoteOperations(simState, [next]);
      if (applied.status === "applied") simState = simState.apply(applied.transaction);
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
  throw new NoteProposalError("invalid-proposal", "Cannot stream text into non-text block.");
}
function appendNoteProposalText(proposal, hunkId, text) {
  const { proposal: valid, counters } = validateProposal(proposal);
  if (valid.status !== "streaming") throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is ${valid.status}.`);
  if (typeof text !== "string") throw new NoteProposalError("invalid-proposal", "Streamed text must be a string.");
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
    throw new NoteProposalError("invalid-proposal", `Cannot stream text into '${hunk.operation.type}' hunk.`);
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
function assertCleanSurrogates(blocks, hunkId) {
  for (const raw of blocks) {
    if (!isPlainObject(raw)) continue;
    if (typeof raw.content === "string" && hasUnpairedSurrogate(raw.content)) {
      throw new NoteProposalError("invalid-proposal", `Hunk '${hunkId}' has an incomplete UTF-16 surrogate.`);
    }
    if (Array.isArray(raw.content)) {
      for (const item of raw.content) {
        const str = typeof item === "string" ? item : isPlainObject(item) && typeof item.text === "string" ? item.text : "";
        if (str && hasUnpairedSurrogate(str)) throw new NoteProposalError("invalid-proposal", `Hunk '${hunkId}' has an incomplete UTF-16 surrogate.`);
      }
    }
    if (Array.isArray(raw.children)) assertCleanSurrogates(raw.children, hunkId);
  }
}
function finishNoteProposal(proposal, status = "ready") {
  const { proposal: valid } = validateProposal(proposal);
  if (status !== "ready" && status !== "cancelled") throw new NoteProposalError("invalid-proposal", "Status must be 'ready' or 'cancelled'.");
  if (valid.status === "cancelled" && status === "ready") throw new NoteProposalError("proposal-closed", "Cancelled proposal cannot become ready.");
  if (status === "ready") {
    for (const h of valid.hunks) {
      if (h.operation.type === "replaceText" && hasUnpairedSurrogate(h.operation.text)) {
        throw new NoteProposalError("invalid-proposal", `Hunk '${h.id}' has an incomplete UTF-16 surrogate.`);
      }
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
    if (start >= 0 && text.slice(start, start + replacement.length) === replacement) return true;
    pos = replacement.indexOf(expect, pos + 1);
  }
  return false;
}
function evaluateHunk(doc, hunk, acceptedIds) {
  for (const needed of hunk.needs) {
    if (!acceptedIds.has(needed)) return { ready: false, conflict: { hunkId: hunk.id, blockId: null, reason: "needs-hunk" } };
  }
  const entries = Object.entries(hunk.base);
  if (!entries.length) return { ready: true, operation: hunk.operation };
  const byId = new Map(locateBlocks(doc, entries.map(([id]) => id)).map((m) => [m.id, m]));
  let effectiveOp = hunk.operation;
  for (const [blockId, expectedFp] of entries) {
    const found = byId.get(blockId);
    if (!found) return { ready: false, conflict: { hunkId: hunk.id, blockId, reason: "block-missing" } };
    const now = expectedFp && readFingerprint(hunk.operation, found.node);
    if (now === expectedFp) continue;
    if (hunk.operation.type === "replaceText" && blockId === hunk.operation.id) {
      const body = textPlace(found.node, hunk.operation.cell)?.body;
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
  if (!Array.isArray(hunkIds)) throw new NoteProposalError("invalid-proposal", "hunkIds must be an array.");
  const chosen = new Set(hunkIds), unknown = new Set(hunkIds);
  for (const h of proposal.hunks) unknown.delete(h.id);
  for (const id of unknown) throw new NoteProposalError("hunk-missing", `Hunk '${String(id)}' not found.`);
  return proposal.hunks.filter((h) => chosen.has(h.id));
}
function simulateHunks(state, proposal, targets) {
  const accepted = new Set(proposal.hunks.filter((h) => h.status === "accepted").map((h) => h.id));
  let working = EditorState.create({ schema: state.schema, doc: state.doc });
  const conflicts = [];
  for (const hunk of targets) {
    if (hunk.status !== "pending") continue;
    const ev = evaluateHunk(working.doc, hunk, accepted);
    if (!ev.ready) {
      conflicts.push(ev.conflict);
      continue;
    }
    try {
      const res = applyNoteOperations(working, [ev.operation]);
      if (res.status === "applied") working = working.apply(res.transaction);
      accepted.add(hunk.id);
    } catch (err) {
      conflicts.push(errorToConflict(err, hunk.id));
    }
  }
  return { doc: working.doc, conflicts };
}
function checkNoteProposal(doc, proposal) {
  const { proposal: valid } = validateProposal(proposal);
  return simulateHunks(EditorState.create({ schema: doc.type.schema, doc }), valid, valid.hunks).conflicts;
}
function previewNoteProposal(state, proposal, hunkIds) {
  const { proposal: valid } = validateProposal(proposal);
  const targets = selectHunks(valid, hunkIds);
  if (valid.status === "cancelled" || !targets.length) return { doc: state.doc, conflicts: [] };
  return simulateHunks(state, valid, targets);
}
function acceptNoteProposal(state, proposal, hunkIds) {
  const { proposal: valid } = validateProposal(proposal);
  if (valid.status === "cancelled") throw new NoteProposalError("proposal-closed", "Cannot accept a cancelled proposal.");
  const targets = selectHunks(valid, hunkIds);
  for (const h of targets) {
    if (h.open) throw new NoteProposalError("proposal-closed", `Hunk '${h.id}' is open. Call finishNoteProposal first.`);
  }
  const ledger = findOperationLedgerState(state);
  const refused = [];
  const digests = {};
  const acceptedSet = /* @__PURE__ */ new Set();
  if (ledger?.judge) {
    const byId = /* @__PURE__ */ new Map();
    for (const h of valid.hunks) {
      if (byId.has(h.id)) throw new NoteProposalError("invalid-proposal", "Hunk ids must be unique.");
      byId.set(h.id, h);
    }
    const verified = /* @__PURE__ */ new Map();
    const visiting = /* @__PURE__ */ new Set();
    const isVerified = (id) => {
      const cached = verified.get(id);
      if (cached !== void 0) return cached;
      if (visiting.has(id)) return false;
      const h = byId.get(id);
      if (!h) return false;
      const opId = `${valid.id}/${h.id}`;
      if (!ledger.has(opId)) {
        verified.set(id, false);
        return false;
      }
      visiting.add(id);
      const ok = h.needs.every(isVerified) && ledger.judge(opId, [h.operation], state.doc).status === "duplicate";
      visiting.delete(id);
      verified.set(id, ok);
      return ok;
    };
    for (const h of valid.hunks) {
      if (isVerified(h.id)) acceptedSet.add(h.id);
    }
  } else {
    for (const h of valid.hunks) {
      if (h.status === "accepted" || ledger?.has(`${valid.id}/${h.id}`)) acceptedSet.add(h.id);
    }
  }
  const tr = closeHistory(state.tr).setTime(0);
  const acceptedNow = [];
  const alreadyDone = /* @__PURE__ */ new Set();
  const conflicts = [];
  for (const hunk of targets) {
    const opId = `${valid.id}/${hunk.id}`;
    if (hunk.status === "accepted") {
      if (ledger?.judge) {
        const verdict2 = ledger.judge(opId, [hunk.operation], tr.doc);
        if (verdict2.status === "conflict" || verdict2.status === "unknown") refused.push({ hunkId: hunk.id, ...verdict2 });
      }
      continue;
    }
    if (hunk.status !== "pending") continue;
    const insertsBlocks = hunk.operation.type === "insert" || hunk.operation.type === "replace";
    if (ledger?.judge && hunk.needs.some((dep) => !acceptedSet.has(dep))) {
      conflicts.push({ hunkId: hunk.id, blockId: null, reason: "needs-hunk" });
      continue;
    }
    const verdict = ledger?.judge?.(opId, [hunk.operation], tr.doc);
    if (verdict?.status === "conflict" || verdict?.status === "unknown") {
      refused.push({ hunkId: hunk.id, ...verdict });
      continue;
    }
    if (verdict ? verdict.status === "duplicate" : ledger?.has(opId) || insertsBlocks && hasOperationBlocks(tr.doc, opId)) {
      alreadyDone.add(hunk.id);
      acceptedSet.add(hunk.id);
      continue;
    }
    const cleanHunk = verdict?.status === "new" ? { ...hunk, operation: verdict.operations[0] } : hunk;
    const ev = evaluateHunk(tr.doc, cleanHunk, acceptedSet);
    if (!ev.ready) {
      conflicts.push(ev.conflict);
      continue;
    }
    try {
      const applied = applyNoteOperations(EditorState.create({ schema: state.schema, doc: tr.doc }), [ev.operation]);
      if (applied.status === "applied") {
        for (const step of applied.transaction.steps) tr.step(step);
      }
      if (verdict?.status === "new") digests[opId] = verdict.digest;
      acceptedNow.push(hunk.id);
      acceptedSet.add(hunk.id);
    } catch (err) {
      conflicts.push(errorToConflict(err, hunk.id));
    }
  }
  const markDone = /* @__PURE__ */ new Set([...acceptedNow, ...alreadyDone]);
  const nextProposal = markDone.size ? keepRead(valid, { ...valid, hunks: valid.hunks.map((h) => markDone.has(h.id) ? { ...h, status: "accepted" } : h) }) : valid;
  const result = { proposal: nextProposal, accepted: acceptedNow, conflicts, ...ledger?.judge ? { refused } : {} };
  if (!acceptedNow.length || !tr.docChanged) return { transaction: null, ...result };
  checkChangedRanges(tr);
  const opIds = acceptedNow.map((id) => `${valid.id}/${id}`);
  tr.setMeta(OPERATION_META_KEY, {
    operationId: opIds[0],
    ...opIds.length > 1 ? { operationIds: opIds } : {},
    ...ledger?.judge ? { digests } : {},
    author: valid.author
  });
  return { transaction: tr, ...result };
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
  const was = placeBlocks(read), is = placeBlocks(state.doc), ledger = findOperationLedgerState(state);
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
  for (const { id: hunkId, status, operation, base, needs } of targets) {
    if (status === "accepted" || ledger?.has(`${valid.id}/${hunkId}`)) continue;
    for (const blockId in base) {
      const now = is.get(blockId);
      let twice = now?.twice;
      if (includesChildren(operation)) now?.node.descendants((node) => {
        twice ||= is.get(node.attrs.id)?.twice;
      });
      if (twice) stopped.set(hunkId, { hunkId, blockId, outcome: "duplicate" });
      else if (now && base[blockId] && !needs.length && base[blockId] !== readFingerprint(operation, now.node)) {
        stopped.set(hunkId, { hunkId, blockId, outcome: "changed" });
      }
    }
  }
  const result = acceptNoteProposal(state, valid, targets.map((h) => h.id).filter((id) => !stopped.has(id)));
  const copies = new Set(Array.from(is.values(), ({ id, node }) => was.has(id) ? "" : fingerprint(node, false)));
  return {
    ...result,
    outcomes: targets.map(({ id: hunkId, base }) => {
      const conflict = result.conflicts.find((c) => c.hunkId === hunkId), ids = Object.keys(base);
      const moved = ids.find((id) => was.has(id) && !is.get(id)?.stays);
      const blockId = conflict ? conflict.blockId : moved ?? ids[0] ?? null, old = was.get(blockId);
      return stopped.get(hunkId) ?? {
        hunkId,
        blockId,
        outcome: conflict ? conflict.reason !== "block-missing" ? "changed" : old && copies.has(fingerprint(old.node, false)) ? "duplicate" : "deleted" : !result.accepted.includes(hunkId) ? "duplicate" : moved ? "moved" : "applied"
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
    throw new NoteProposalError("invalid-proposal", cause instanceof Error ? cause.message : "Invalid format plan.", { cause });
  }
  const byId = new Map(locateBlocks(doc, checked.blocks.map((b) => b.id)).map((m) => [m.id, m.node]));
  const ops = [];
  let seq = 0;
  for (const entry of checked.blocks) {
    const node = byId.get(entry.id);
    if (!node) continue;
    const nextNodes = formatNoteBlockSegments(doc.type.schema, node, entry.segments, () => `${base.id}/fmt/${++seq}`);
    if (nextNodes.length === 1 && nextNodes[0].eq(node)) continue;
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
  finishNoteProposal,
  previewNoteProposal,
  rejectNoteProposal,
  validateProposal
};
