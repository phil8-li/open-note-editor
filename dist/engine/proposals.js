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
  hasOperationPrefixInDoc,
  hasUnpairedSurrogate,
  isGraphemeBoundary,
  isValidId,
  MAX_INSERTED_BLOCKS,
  MAX_OPERATION_CHARS,
  MAX_OPERATIONS,
  OPERATION_META_KEY,
  validateAuthor,
  validateOperationsStatic
} from "./operations.js";
var SOURCE_KEYS = /* @__PURE__ */ new Set(["id", "title", "url", "blockId"]);
var PROPOSAL_KEYS = /* @__PURE__ */ new Set(["version", "id", "author", "sources", "status", "hunks"]);
var HUNK_KEYS = /* @__PURE__ */ new Set(["id", "operation", "base", "needs", "open", "status"]);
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
function validateSources(sources) {
  if (sources === void 0) return [];
  if (!Array.isArray(sources)) throw new NoteProposalError("invalid-proposal", "Proposal sources must be an array.");
  return sources.map((s, i) => {
    if (!isPlainObject(s) || !hasOnlyKeys(s, SOURCE_KEYS) || !isValidId(s.id) || s.title !== void 0 && typeof s.title !== "string" || s.url !== void 0 && typeof s.url !== "string" || s.blockId !== void 0 && !isValidId(s.blockId)) {
      throw new NoteProposalError("invalid-proposal", `Invalid source at index ${i}.`);
    }
    return { id: s.id, ...s.title !== void 0 ? { title: s.title } : {}, ...s.url !== void 0 ? { url: s.url } : {}, ...s.blockId !== void 0 ? { blockId: s.blockId } : {} };
  });
}
function validateProposal(proposal) {
  if (!isPlainObject(proposal) || !hasOnlyKeys(proposal, PROPOSAL_KEYS) || proposal.version !== 1 || !isValidId(proposal.id) || proposal.status !== "streaming" && proposal.status !== "ready" && proposal.status !== "cancelled" || !Array.isArray(proposal.hunks)) {
    throw new NoteProposalError("invalid-proposal", "Invalid NoteProposal object.");
  }
  try {
    validateAuthor(proposal.author);
  } catch (cause) {
    throw new NoteProposalError("invalid-proposal", "Invalid proposal author.", { cause });
  }
  validateSources(proposal.sources);
  if (proposal.hunks.length > MAX_OPERATIONS) throw new NoteProposalError("too-large", `Proposal exceeds ${MAX_OPERATIONS} hunks.`);
  for (let i = 0; i < proposal.hunks.length; i++) {
    const h = proposal.hunks[i];
    if (!isPlainObject(h) || !hasOnlyKeys(h, HUNK_KEYS) || !isValidId(h.id) || !isPlainObject(h.base) || !Array.isArray(h.needs) || !h.needs.every(isValidId) || typeof h.open !== "boolean" || h.status !== "pending" && h.status !== "accepted" && h.status !== "rejected") {
      throw new NoteProposalError("invalid-proposal", `Invalid hunk at index ${i}.`);
    }
  }
  return proposal;
}
function checkLimits(hunks, extra = []) {
  const counters = { blocks: 0, chars: 0 };
  try {
    validateOperationsStatic(hunks.map((h) => h.operation).concat(extra), counters);
  } catch (err) {
    if (err instanceof NoteOperationError && err.code === "too-large") throw new NoteProposalError("too-large", err.message, { cause: err });
    throw new NoteProposalError("invalid-proposal", err instanceof Error ? err.message : "Invalid operation.", { cause: err });
  }
  if (counters.blocks > MAX_INSERTED_BLOCKS || counters.chars > MAX_OPERATION_CHARS) {
    throw new NoteProposalError("too-large", "Proposal exceeds block or character limit.");
  }
}
function recordTouched(op, hunkId, touchedBy) {
  const mark = (blocks) => {
    for (const b of blocks) {
      if (isPlainObject(b) && typeof b.id === "string" && b.id) touchedBy.set(b.id, hunkId);
      if (isPlainObject(b) && Array.isArray(b.children)) mark(b.children);
    }
  };
  if (op.type === "insert") mark(op.blocks);
  else if (op.type === "replace") {
    touchedBy.set(op.id, hunkId);
    mark(op.blocks);
  } else if (op.type === "update" || op.type === "replaceText") touchedBy.set(op.id, hunkId);
  else for (const id of op.ids) touchedBy.set(id, hunkId);
}
function createNoteProposal(input) {
  if (!isPlainObject(input) || !isValidId(input.id)) throw new NoteProposalError("invalid-proposal", "Invalid proposal id.");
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
  const valid = validateProposal(proposal);
  if (valid.status !== "streaming") throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is ${valid.status}.`);
  if (!Array.isArray(operations)) throw new NoteProposalError("invalid-proposal", "Operations must be an array.");
  if (!operations.length) return valid;
  checkLimits(valid.hunks, operations);
  let simState = EditorState.create({ schema: doc.type.schema, doc });
  const touchedBy = /* @__PURE__ */ new Map();
  const existingIds = /* @__PURE__ */ new Set();
  for (const h of valid.hunks) {
    existingIds.add(h.id);
    if (h.status === "rejected") continue;
    const applied = applyNoteOperations(simState, [h.operation]);
    if (applied.status === "applied") simState = simState.apply(applied.transaction);
    recordTouched(h.operation, h.id, touchedBy);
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
      let blockSeq = 0;
      const assign = () => `${valid.id}/${hunkId}/${blockSeq++}`;
      const prep = assignIdsAndCollect(rawOp.blocks, assign, rawOp.type === "replace" ? rawOp.id : void 0);
      preparedOp = rawOp.type === "insert" ? { type: "insert", place: rawOp.place, blocks: prep.blocks } : { type: "replace", id: rawOp.id, blocks: prep.blocks };
    }
    const { readIds, anchorIds } = referencedIds(preparedOp);
    const allRefs = Array.from(/* @__PURE__ */ new Set([...readIds, ...anchorIds]));
    const byId = new Map(allRefs.length ? locateBlocks(simState.doc, allRefs).map((m) => [m.id, m]) : []);
    const base = {};
    const withChildren = includesChildren(preparedOp);
    for (const id of readIds) {
      const found = byId.get(id);
      if (!found) throw new NoteOperationError("block-missing", `Block '${id}' not found.`, { index: i, blockId: id });
      base[id] = fingerprint(found.node, withChildren);
    }
    for (const id of anchorIds) {
      if (!byId.has(id)) throw new NoteOperationError("block-missing", `Anchor '${id}' not found.`, { index: i, blockId: id });
      if (!(id in base)) base[id] = "";
    }
    const needs = Array.from(new Set(allRefs.map((id) => touchedBy.get(id)).filter((v) => Boolean(v))));
    const simResult = applyNoteOperations(simState, [preparedOp]);
    if (simResult.status === "applied") simState = simState.apply(simResult.transaction);
    recordTouched(preparedOp, hunkId, touchedBy);
    nextHunks.push({ id: hunkId, operation: preparedOp, base, needs, open: openFlag, status: "pending" });
  }
  return { ...valid, hunks: nextHunks };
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
  const valid = validateProposal(proposal);
  if (valid.status !== "streaming") throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is ${valid.status}.`);
  if (typeof text !== "string") throw new NoteProposalError("invalid-proposal", "Streamed text must be a string.");
  const index = valid.hunks.findIndex((h) => h.id === hunkId);
  if (index === -1) throw new NoteProposalError("hunk-missing", `Hunk '${hunkId}' not found.`);
  const hunk = valid.hunks[index];
  if (!hunk.open) throw new NoteProposalError("proposal-closed", `Hunk '${hunkId}' is closed.`);
  if (!text) return valid;
  let nextOp;
  if (hunk.operation.type === "insert") {
    const blocks = hunk.operation.blocks.slice();
    blocks[blocks.length - 1] = appendTextToBlock(blocks[blocks.length - 1], text);
    nextOp = { ...hunk.operation, blocks };
  } else if (hunk.operation.type === "replaceText") {
    nextOp = { ...hunk.operation, text: hunk.operation.text + text };
  } else {
    throw new NoteProposalError("invalid-proposal", `Cannot stream text into '${hunk.operation.type}' hunk.`);
  }
  const nextHunks = valid.hunks.slice();
  nextHunks[index] = { ...hunk, operation: nextOp };
  checkLimits(nextHunks);
  return { ...valid, hunks: nextHunks };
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
  const valid = validateProposal(proposal);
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
function evaluateHunk(doc, hunk, acceptedIds) {
  for (const needed of hunk.needs) {
    if (!acceptedIds.has(needed)) return { ready: false, conflict: { hunkId: hunk.id, blockId: null, reason: "needs-hunk" } };
  }
  const entries = Object.entries(hunk.base);
  if (!entries.length) return { ready: true, operation: hunk.operation };
  const byId = new Map(locateBlocks(doc, entries.map(([id]) => id)).map((m) => [m.id, m]));
  const withChildren = includesChildren(hunk.operation);
  let effectiveOp = hunk.operation;
  for (const [blockId, expectedFp] of entries) {
    const found = byId.get(blockId);
    if (!found) return { ready: false, conflict: { hunkId: hunk.id, blockId, reason: "block-missing" } };
    if (!expectedFp || fingerprint(found.node, withChildren) === expectedFp) continue;
    if (hunk.operation.type === "replaceText" && blockId === hunk.operation.id) {
      const body = found.node.firstChild;
      if (body?.isTextblock && hunk.operation.expect.length > 0) {
        const text = extractBlockBodyText(body);
        const first = text.indexOf(hunk.operation.expect);
        const end = first + hunk.operation.expect.length;
        if (first >= 0 && text.indexOf(hunk.operation.expect, first + 1) === -1 && isGraphemeBoundary(text, first) && isGraphemeBoundary(text, end)) {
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
  const known = new Set(proposal.hunks.map((h) => h.id));
  const chosen = /* @__PURE__ */ new Set();
  for (const id of hunkIds) {
    if (!known.has(id)) throw new NoteProposalError("hunk-missing", `Hunk '${String(id)}' not found.`);
    chosen.add(id);
  }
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
  const valid = validateProposal(proposal);
  return simulateHunks(EditorState.create({ schema: doc.type.schema, doc }), valid, valid.hunks).conflicts;
}
function previewNoteProposal(state, proposal, hunkIds) {
  const valid = validateProposal(proposal);
  const targets = selectHunks(valid, hunkIds);
  if (valid.status === "cancelled" || !targets.length) return { doc: state.doc, conflicts: [] };
  return simulateHunks(state, valid, targets);
}
function acceptNoteProposal(state, proposal, hunkIds) {
  const valid = validateProposal(proposal);
  if (valid.status === "cancelled") throw new NoteProposalError("proposal-closed", "Cannot accept a cancelled proposal.");
  const targets = selectHunks(valid, hunkIds);
  for (const h of targets) {
    if (h.open) throw new NoteProposalError("proposal-closed", `Hunk '${h.id}' is open. Call finishNoteProposal first.`);
  }
  const ledger = findOperationLedgerState(state);
  const acceptedSet = new Set(valid.hunks.filter((h) => h.status === "accepted" || ledger?.has(`${valid.id}/${h.id}`)).map((h) => h.id));
  const tr = closeHistory(state.tr);
  const acceptedNow = [];
  const alreadyDone = /* @__PURE__ */ new Set();
  const conflicts = [];
  for (const hunk of targets) {
    if (hunk.status !== "pending") continue;
    const opId = `${valid.id}/${hunk.id}`;
    const insertsBlocks = hunk.operation.type === "insert" || hunk.operation.type === "replace";
    if (ledger?.has(opId) || insertsBlocks && hasOperationPrefixInDoc(tr.doc, opId)) {
      alreadyDone.add(hunk.id);
      acceptedSet.add(hunk.id);
      continue;
    }
    const ev = evaluateHunk(tr.doc, hunk, acceptedSet);
    if (!ev.ready) {
      conflicts.push(ev.conflict);
      continue;
    }
    try {
      const applied = applyNoteOperations(EditorState.create({ schema: state.schema, doc: tr.doc }), [ev.operation]);
      if (applied.status === "applied") {
        for (const step of applied.transaction.steps) tr.step(step);
      }
      acceptedNow.push(hunk.id);
      acceptedSet.add(hunk.id);
    } catch (err) {
      conflicts.push(errorToConflict(err, hunk.id));
    }
  }
  const markDone = /* @__PURE__ */ new Set([...acceptedNow, ...alreadyDone]);
  const nextProposal = markDone.size ? { ...valid, hunks: valid.hunks.map((h) => markDone.has(h.id) ? { ...h, status: "accepted" } : h) } : valid;
  if (!acceptedNow.length || !tr.docChanged) {
    return { transaction: null, proposal: nextProposal, accepted: acceptedNow, conflicts };
  }
  checkChangedRanges(tr);
  const opIds = acceptedNow.map((id) => `${valid.id}/${id}`);
  tr.setMeta(OPERATION_META_KEY, {
    operationId: opIds[0],
    ...opIds.length > 1 ? { operationIds: opIds } : {},
    author: valid.author
  });
  return { transaction: tr, proposal: nextProposal, accepted: acceptedNow, conflicts };
}
function rejectNoteProposal(proposal, hunkIds) {
  const valid = validateProposal(proposal);
  const rejectSet = new Set(selectHunks(valid, hunkIds).filter((h) => h.status === "pending").map((h) => h.id));
  if (!rejectSet.size) return valid;
  return { ...valid, hunks: valid.hunks.map((h) => rejectSet.has(h.id) ? { ...h, status: "rejected" } : h) };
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
  appendNoteProposalText,
  checkNoteProposal,
  createNoteFormatProposal,
  createNoteProposal,
  extendNoteProposal,
  finishNoteProposal,
  previewNoteProposal,
  rejectNoteProposal
};
