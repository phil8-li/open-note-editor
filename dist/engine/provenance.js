// src/engine/provenance.ts
import { isPlainObject, NoteOperationError, NoteProposalError } from "./errors.js";
import { isValidId, MAX_OPERATION_CHARS, measureJsonChars } from "./operations.js";
import { acceptedNeedsForOperation, checkNoteProposal, extendNoteProposal, validateProposal } from "./proposals.js";
var MAX_PROVENANCE_ENTRIES = 5e3;
var PROVENANCE_KEYS = /* @__PURE__ */ new Set(["version", "proposalId", "entries"]);
var ENTRY_KEYS = /* @__PURE__ */ new Set(["hunkId", "sourceId", "sourceVersion", "place"]);
var PLACE_KEYS = /* @__PURE__ */ new Set(["blockId", "cell", "from", "to", "quote"]);
var SOURCE_VERSION_KEYS = /* @__PURE__ */ new Set(["id", "version"]);
var TEXT_RELOCATE_KEYS = /* @__PURE__ */ new Set(["id", "cell", "from", "to"]);
var NOTE_PLACE_KEYS = /* @__PURE__ */ new Set(["before", "after", "inside", "at"]);
var isCount = (value) => Number.isInteger(value) && value >= 0;
function isStrictPlainObject(value, allowed) {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) return false;
  const descs = Object.getOwnPropertyDescriptors(value);
  for (const key of Object.keys(descs)) {
    const d = descs[key];
    if (!d.enumerable || d.get || d.set || !allowed.has(key)) return false;
  }
  return true;
}
function isStrictArray(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  const descs = Object.getOwnPropertyDescriptors(value);
  for (const key of Object.keys(descs)) {
    if (key === "length") continue;
    const idx = Number(key);
    const d = descs[key];
    if (!Number.isInteger(idx) || idx < 0 || idx >= value.length || String(idx) !== key || !d.enumerable || d.get || d.set) {
      return false;
    }
  }
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(descs, String(i))) return false;
  }
  return true;
}
function validateUniqueProposal(proposal) {
  const { proposal: valid } = validateProposal(proposal);
  const seen = /* @__PURE__ */ new Set();
  for (const h of valid.hunks) {
    if (seen.has(h.id)) throw new NoteProposalError("invalid-proposal", "Hunk ids must be unique.");
    seen.add(h.id);
  }
  return valid;
}
function readSourcePlace(place) {
  if (!isStrictPlainObject(place, PLACE_KEYS)) return null;
  const { blockId, cell, from, to, quote } = place;
  if (blockId !== void 0 && !isValidId(blockId)) return null;
  let cleanCell;
  if (cell !== void 0) {
    if (!Array.isArray(cell) || cell.length !== 2 || !isStrictArray(cell) || !isCount(cell[0]) || !isCount(cell[1])) return null;
    cleanCell = [cell[0], cell[1]];
  }
  if (from === void 0 !== (to === void 0)) return null;
  if (from !== void 0 && (!isCount(from) || !isCount(to) || from > to)) return null;
  if (quote !== void 0 && typeof quote !== "string") return null;
  return {
    ...blockId !== void 0 ? { blockId } : {},
    ...cleanCell !== void 0 ? { cell: cleanCell } : {},
    ...from !== void 0 ? { from, to } : {},
    ...quote !== void 0 ? { quote } : {}
  };
}
function invalidProvenance(what) {
  throw new NoteProposalError("invalid-proposal", `Invalid provenance: ${what}.`);
}
function readProvenanceForProposal(valid, json) {
  if (!isStrictPlainObject(json, PROVENANCE_KEYS) || json.version !== 1) {
    invalidProvenance("wrong form or unsupported version");
  }
  if (typeof json.proposalId !== "string" || json.proposalId !== valid.id) {
    invalidProvenance("proposalId does not match the proposal");
  }
  if (!Array.isArray(json.entries) || Object.getPrototypeOf(json.entries) !== Array.prototype) {
    invalidProvenance("entries must be an array");
  }
  if (json.entries.length > MAX_PROVENANCE_ENTRIES) {
    throw new NoteProposalError("too-large", `Provenance exceeds ${MAX_PROVENANCE_ENTRIES} entries.`);
  }
  if (!isStrictArray(json.entries)) invalidProvenance("entries must be a plain array");
  const hunks = new Set(valid.hunks.map((h) => h.id));
  const sources = new Set(valid.sources.map((s) => s.id));
  const versions = /* @__PURE__ */ new Map();
  const chars = { chars: 0 };
  measureJsonChars({ version: 1, proposalId: valid.id }, chars);
  const cleanEntries = new Array(json.entries.length);
  for (let i = 0; i < json.entries.length; i++) {
    const raw = json.entries[i];
    if (!isStrictPlainObject(raw, ENTRY_KEYS)) invalidProvenance(`entry ${i}`);
    const { hunkId, sourceId, sourceVersion, place } = raw;
    if (!isValidId(hunkId) || !isValidId(sourceId) || !isValidId(sourceVersion)) invalidProvenance(`entry ${i}`);
    if (!hunks.has(hunkId)) invalidProvenance(`entry ${i} names a hunk that is not in the proposal`);
    if (!sources.has(sourceId)) invalidProvenance(`entry ${i} names a source that is not in the proposal`);
    let cleanPlace;
    if (place !== void 0) {
      const parsed = readSourcePlace(place);
      if (!parsed) invalidProvenance(`entry ${i} has an invalid place`);
      cleanPlace = parsed;
    }
    const pair = JSON.stringify([hunkId, sourceId]);
    const prevVersion = versions.get(pair);
    if (prevVersion !== void 0 && prevVersion !== sourceVersion) {
      invalidProvenance(`entry ${i} has a conflicting version for a source`);
    }
    versions.set(pair, sourceVersion);
    const cleanEntry = {
      hunkId,
      sourceId,
      sourceVersion,
      ...cleanPlace !== void 0 ? { place: cleanPlace } : {}
    };
    measureJsonChars(cleanEntry, chars);
    if (chars.chars > MAX_OPERATION_CHARS) {
      throw new NoteProposalError("too-large", `Provenance exceeds character limit (${MAX_OPERATION_CHARS}).`);
    }
    cleanEntries[i] = cleanEntry;
  }
  return { version: 1, proposalId: valid.id, entries: cleanEntries };
}
function readNoteProvenance(proposal, json) {
  const valid = validateUniqueProposal(proposal);
  return readProvenanceForProposal(valid, json);
}
function bindNoteProvenance(proposal, entries) {
  const valid = validateUniqueProposal(proposal);
  return readProvenanceForProposal(valid, { version: 1, proposalId: valid.id, entries });
}
function reviewNoteProposal(doc, proposal, provenance, sources) {
  const valid = validateUniqueProposal(proposal);
  const entries = provenance === null ? [] : readProvenanceForProposal(valid, provenance).entries;
  if (!Array.isArray(sources) || Object.getPrototypeOf(sources) !== Array.prototype) {
    throw new NoteProposalError("invalid-proposal", "Source versions must be an array.");
  }
  if (sources.length > MAX_PROVENANCE_ENTRIES) {
    throw new NoteProposalError("too-large", `Source version list exceeds ${MAX_PROVENANCE_ENTRIES} items.`);
  }
  if (!isStrictArray(sources)) {
    throw new NoteProposalError("invalid-proposal", "Source versions must be a plain array.");
  }
  const now = /* @__PURE__ */ new Map();
  for (let i = 0; i < sources.length; i++) {
    const item = sources[i];
    if (!isStrictPlainObject(item, SOURCE_VERSION_KEYS) || !isValidId(item.id) || !isValidId(item.version)) {
      throw new NoteProposalError("invalid-proposal", `Invalid source version at index ${i}.`);
    }
    const prev = now.get(item.id);
    if (prev !== void 0 && prev !== item.version) {
      throw new NoteProposalError("invalid-proposal", `Conflicting versions for source at index ${i}.`);
    }
    now.set(item.id, item.version);
  }
  const conflicts = new Map(checkNoteProposal(doc, valid).map((c) => [c.hunkId, c]));
  const entriesByHunk = /* @__PURE__ */ new Map();
  for (const entry of entries) {
    let list = entriesByHunk.get(entry.hunkId);
    if (!list) {
      list = [];
      entriesByHunk.set(entry.hunkId, list);
    }
    list.push(entry);
  }
  const own = /* @__PURE__ */ new Map();
  for (const h of valid.hunks) {
    const mine = entriesByHunk.get(h.id) ?? [];
    const changedSet = /* @__PURE__ */ new Set();
    const missingSet = /* @__PURE__ */ new Set();
    for (const e of mine) {
      if (!now.has(e.sourceId)) missingSet.add(e.sourceId);
      else if (now.get(e.sourceId) !== e.sourceVersion) changedSet.add(e.sourceId);
    }
    const changedSources = Array.from(changedSet);
    const missingSources = Array.from(missingSet);
    const source = changedSources.length ? "source-changed" : missingSources.length || !mine.length ? "unknown" : "valid";
    own.set(h.id, { needs: h.needs, source, changedSources, missingSources, entries: mine });
  }
  return valid.hunks.map(({ id, status }) => {
    const info = own.get(id);
    const reached = new Set(info.needs);
    for (const need of reached) {
      for (const next of own.get(need)?.needs ?? []) reached.add(next);
    }
    reached.delete(id);
    const through = [];
    let hasUnknownDep = false;
    for (const need of reached) {
      const dep = own.get(need);
      if (!dep || dep.source === "unknown") {
        through.push(need);
        hasUnknownDep = true;
      } else if (dep.source === "source-changed") {
        through.push(need);
      }
    }
    const source = info.source === "source-changed" ? "source-changed" : info.source === "unknown" || hasUnknownDep ? "unknown" : through.length ? "dependency-affected" : "valid";
    return {
      hunkId: id,
      hunk: status,
      source,
      changedSources: info.changedSources,
      missingSources: info.missingSources,
      through,
      entries: info.entries,
      conflict: conflicts.get(id) ?? null
    };
  });
}
function readReplaceTextPlace(place) {
  if (!isStrictPlainObject(place, TEXT_RELOCATE_KEYS)) return null;
  const { id, cell, from, to } = place;
  if (!isValidId(id) || !isCount(from) || !isCount(to) || from > to) return null;
  let cleanCell;
  if (cell !== void 0) {
    if (!Array.isArray(cell) || cell.length !== 2 || !isStrictArray(cell) || !isCount(cell[0]) || !isCount(cell[1])) return null;
    cleanCell = [cell[0], cell[1]];
  }
  return { id, ...cleanCell !== void 0 ? { cell: cleanCell } : {}, from, to };
}
function readBlockPlace(place) {
  if (!isStrictPlainObject(place, NOTE_PLACE_KEYS)) return null;
  const keys = Object.keys(place);
  if (keys.length !== 1) return null;
  const k = keys[0];
  if (k === "at") return place.at === "start" || place.at === "end" ? { at: place.at } : null;
  const target = place[k];
  if (!isValidId(target)) return null;
  if (k === "before") return { before: target };
  if (k === "after") return { after: target };
  if (k === "inside") return { inside: target };
  return null;
}
function relocateNoteHunk(doc, proposal, hunkId, place) {
  const valid = validateUniqueProposal(proposal);
  if (typeof hunkId !== "string") throw new NoteProposalError("hunk-missing", "Hunk not found.");
  const at = valid.hunks.findIndex((h) => h.id === hunkId);
  const hunk = valid.hunks[at];
  if (!hunk) throw new NoteProposalError("hunk-missing", `Hunk '${hunkId}' not found.`);
  const refused = (reason) => ({
    status: "refused",
    hunkId,
    reason
  });
  if (valid.status === "cancelled") {
    throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is cancelled.`);
  }
  if (valid.status !== "ready" || hunk.open) return refused("proposal-open");
  if (hunk.status !== "pending") return refused("hunk-closed");
  const { operation } = hunk;
  let next;
  if (operation.type === "replaceText") {
    const target = readReplaceTextPlace(place);
    if (!target) return refused("invalid-place");
    next = {
      type: "replaceText",
      id: target.id,
      ...target.cell !== void 0 ? { cell: target.cell } : {},
      from: target.from,
      to: target.to,
      expect: operation.expect,
      text: operation.text
    };
  } else if (operation.type === "insert") {
    const target = readBlockPlace(place);
    if (!target) return refused("invalid-place");
    next = { type: "insert", place: target, blocks: operation.blocks };
  } else if (operation.type === "move") {
    const target = readBlockPlace(place);
    if (!target) return refused("invalid-place");
    next = { type: "move", ids: [...operation.ids], place: target };
  } else {
    return refused("not-relocatable");
  }
  try {
    const priorHunks = valid.hunks.slice(0, at);
    const earlier = extendNoteProposal({ ...valid, status: "streaming", hunks: priorHunks }, doc, [next]);
    const relocatedHunk = earlier.hunks[at];
    const { base } = relocatedHunk;
    if (operation.type === "move" && operation.ids.some((id) => base[id] !== hunk.base[id])) {
      return refused("text-changed");
    }
    const storedOp = next.type === "insert" ? relocatedHunk.operation : next;
    const needSet = /* @__PURE__ */ new Set([...acceptedNeedsForOperation(doc, priorHunks, storedOp), ...relocatedHunk.needs]);
    const needs = priorHunks.map((h) => h.id).filter((id) => needSet.has(id));
    const nextHunks = valid.hunks.with(at, { ...hunk, operation: storedOp, base, needs: [...needs] });
    return { status: "relocated", hunkId, needs: [...needs], proposal: { ...valid, hunks: nextHunks } };
  } catch (error) {
    if (error instanceof NoteOperationError) {
      return refused(
        error.code === "block-missing" ? "block-missing" : error.code === "text-changed" ? "text-changed" : "invalid-place"
      );
    }
    if (error instanceof NoteProposalError && error.code === "invalid-proposal") {
      return refused("invalid-place");
    }
    throw error;
  }
}
export {
  bindNoteProvenance,
  readNoteProvenance,
  relocateNoteHunk,
  reviewNoteProposal
};
