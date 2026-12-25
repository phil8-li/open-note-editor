// src/engine/operations.ts
import { closeHistory } from "@tiptap/pm/history";
import { Fragment } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import {
  applyBlockDeletions,
  checkChangedRanges,
  defaultBlockId,
  getNoteBlockSchema,
  locateBlocks
} from "../block-actions.js";
import { blockToNodeLossless, extractBlockBodyText, getSchemaMeta, isValidKnownPropValue } from "./document.js";
import { canonicalOperations, evictionBits, FILTER_BYTES } from "./digest.js";
import { hasOnlyKeys, isPlainObject, NoteDocumentError, NoteOperationError } from "./errors.js";
import { isOperationBlockId, OPERATION_META_KEY } from "../operation-id.js";
import { PRESERVED_PROPS_KEY, UNKNOWN_BLOCK_TYPE, UNKNOWN_INLINE_TYPE } from "./placeholders.js";
var MAX_OPERATIONS = 1e3;
var MAX_INSERTED_BLOCKS = 2e3;
var MAX_OPERATION_CHARS = 1e6;
var MAX_ID_LENGTH = 200;
var MAX_OPERATION_ID_LENGTH = 180;
var DEFAULT_LEDGER_LIMIT = 1e4;
var OP_KEYS = {
  insert: /* @__PURE__ */ new Set(["type", "place", "blocks"]),
  replace: /* @__PURE__ */ new Set(["type", "id", "blocks"]),
  update: /* @__PURE__ */ new Set(["type", "id", "blockType", "props"]),
  replaceText: /* @__PURE__ */ new Set(["type", "id", "cell", "from", "to", "expect", "text"]),
  remove: /* @__PURE__ */ new Set(["type", "ids"]),
  move: /* @__PURE__ */ new Set(["type", "ids", "place"])
};
var graphemes = /* @__PURE__ */ new Intl.Segmenter(void 0, { granularity: "grapheme" });
function fail(code, message, index, blockId, cause) {
  throw new NoteOperationError(code, message, { index, blockId, cause });
}
function isValidId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH;
}
function isValidOperationId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_OPERATION_ID_LENGTH;
}
function isGraphemeBoundary(text, offset) {
  if (offset < 0 || offset > text.length) return false;
  if (offset === 0 || offset === text.length) return true;
  const prev = text.charCodeAt(offset - 1);
  const next = text.charCodeAt(offset);
  if (prev >= 32 && prev <= 126 && next >= 32 && next <= 126) return true;
  for (const seg of graphemes.segment(text)) {
    if (seg.index === offset) return true;
    if (seg.index > offset) return false;
  }
  return false;
}
function hasUnpairedSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 55296 && c <= 56319) {
      const n = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (n >= 56320 && n <= 57343) i++;
      else return true;
    } else if (c >= 56320 && c <= 57343) return true;
  }
  return false;
}
function measureJsonChars(root, counters, limit = MAX_OPERATION_CHARS) {
  const stack = [root];
  while (stack.length > 0 && counters.chars <= limit) {
    const val = stack.pop();
    if (typeof val === "string") {
      counters.chars += val.length + 2;
    } else if (val === null || val === void 0) {
      counters.chars += 4;
    } else if (typeof val === "boolean") {
      counters.chars += val ? 4 : 5;
    } else if (typeof val === "number") {
      counters.chars += Number.isFinite(val) ? String(val).length : 4;
    } else if (Array.isArray(val)) {
      counters.chars += 2 + (val.length > 1 ? val.length - 1 : 0);
      for (let i = val.length - 1; i >= 0; i--) stack.push(val[i]);
    } else if (typeof val === "object") {
      const keys = Object.keys(val);
      counters.chars += 2;
      for (let i = keys.length - 1; i >= 0; i--) {
        const k = keys[i];
        const v = val[k];
        if (v === void 0) continue;
        counters.chars += k.length + 4;
        stack.push(v);
      }
    }
  }
}
function countBlocksAndValidateIds(blocks, counters, index) {
  const stack = [blocks];
  while (stack.length > 0) {
    const list = stack.pop();
    for (let i = 0; i < list.length; i++) {
      const raw = list[i];
      if (++counters.blocks > MAX_INSERTED_BLOCKS) return;
      if (!isPlainObject(raw)) continue;
      if (raw.id !== void 0 && !isValidId(raw.id)) {
        fail("invalid-operation", "Invalid block id: use 1..200 chars.", index);
      }
      if (Array.isArray(raw.children) && raw.children.length > 0) {
        stack.push(raw.children);
      }
    }
  }
  measureJsonChars(blocks, counters);
}
function validatePlace(place, index) {
  if (!isPlainObject(place)) fail("invalid-operation", "Invalid place: pass { before | after | inside | at }.", index);
  const keys = Object.keys(place);
  if (keys.length !== 1) fail("invalid-operation", "Invalid place: specify exactly one target key.", index);
  const k = keys[0];
  if (k === "at") {
    if (place.at !== "start" && place.at !== "end") fail("invalid-operation", "Invalid place.at: use 'start' or 'end'.", index);
    return place;
  }
  if ((k === "before" || k === "after" || k === "inside") && isValidId(place[k])) return place;
  fail("invalid-operation", `Invalid place.${k}: pass a valid block id.`, index);
}
function validateAuthor(author) {
  if (!isPlainObject(author)) fail("invalid-operation", "Invalid author: pass { kind, id, name? }.");
  for (const k in author) {
    if (k !== "kind" && k !== "id" && k !== "name") fail("invalid-operation", `Unknown author key '${k}'.`);
  }
  if (author.kind !== "person" && author.kind !== "agent" || !isValidId(author.id) || author.name !== void 0 && (typeof author.name !== "string" || author.name.length > MAX_ID_LENGTH)) {
    fail("invalid-operation", "Invalid author: use kind 'person'|'agent' and non-empty id <= 200 chars.");
  }
  return author;
}
function validateOperationsStatic(operations, counters = { blocks: 0, chars: 0 }) {
  if (!Array.isArray(operations)) fail("invalid-operation", "Operations must be an array.");
  if (operations.length > MAX_OPERATIONS) fail("too-large", `Operation count exceeds limit (${MAX_OPERATIONS}). Split the batch.`);
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    if (!isPlainObject(op) || typeof op.type !== "string" || !Object.hasOwn(OP_KEYS, op.type)) {
      fail("invalid-operation", "Unknown or malformed operation.", i);
    }
    if (!hasOnlyKeys(op, OP_KEYS[op.type])) {
      fail("invalid-operation", `Operation '${op.type}' has an unknown key.`, i);
    }
    switch (op.type) {
      case "insert":
        validatePlace(op.place, i);
        if (!Array.isArray(op.blocks) || !op.blocks.length) fail("invalid-operation", "Insert needs non-empty blocks.", i);
        countBlocksAndValidateIds(op.blocks, counters, i);
        break;
      case "replace":
        if (!isValidId(op.id)) fail("invalid-operation", "Invalid replace id.", i);
        if (!Array.isArray(op.blocks) || !op.blocks.length) fail("invalid-operation", "Replace needs non-empty blocks.", i, op.id);
        countBlocksAndValidateIds(op.blocks, counters, i);
        break;
      case "update":
        if (!isValidId(op.id)) fail("invalid-operation", "Invalid update id.", i);
        if (op.blockType !== void 0 && (typeof op.blockType !== "string" || !op.blockType) || op.props !== void 0 && !isPlainObject(op.props) || op.blockType === void 0 && op.props === void 0) {
          fail("invalid-operation", "Update requires blockType or props object.", i, op.id);
        }
        measureJsonChars(op, counters);
        break;
      case "replaceText":
        if (!isValidId(op.id)) fail("invalid-operation", "Invalid replaceText id.", i);
        if (!Number.isInteger(op.from) || !Number.isInteger(op.to) || op.from < 0 || op.to < op.from || typeof op.expect !== "string" || typeof op.text !== "string") {
          fail("invalid-operation", "Invalid replaceText fields: pass integer 0 <= from <= to and string expect/text.", i, op.id);
        }
        if (op.cell !== void 0 && !(Array.isArray(op.cell) && op.cell.length === 2 && op.cell.every((n) => Number.isInteger(n) && n >= 0))) {
          fail("invalid-operation", "Invalid replaceText cell: pass [row, column], both from 0.", i, op.id);
        }
        counters.chars += op.text.length + op.expect.length;
        break;
      case "remove":
        if (!Array.isArray(op.ids) || !op.ids.length || !op.ids.every(isValidId)) fail("invalid-operation", "Remove requires a non-empty array of block ids.", i);
        measureJsonChars(op.ids, counters);
        break;
      case "move":
        if (!Array.isArray(op.ids) || !op.ids.length || !op.ids.every(isValidId)) fail("invalid-operation", "Move requires a non-empty array of block ids.", i);
        validatePlace(op.place, i);
        measureJsonChars(op.ids, counters);
        break;
    }
    if (counters.blocks > MAX_INSERTED_BLOCKS) fail("too-large", `Inserted block limit (${MAX_INSERTED_BLOCKS}) exceeded.`, i);
    if (counters.chars > MAX_OPERATION_CHARS) fail("too-large", `Character limit (${MAX_OPERATION_CHARS}) exceeded.`, i);
  }
}
function assignIdsAndCollect(blocks, assignTopLevel, assignNested, firstFallbackId) {
  const allIds = [];
  const topLevelIds = [];
  const walk = (list, isTop) => list.map((raw, idx) => {
    if (!isPlainObject(raw)) {
      const assigned = isTop ? assignTopLevel(idx) : assignNested();
      allIds.push(assigned);
      if (isTop) topLevelIds.push(assigned);
      return {
        id: assigned,
        type: UNKNOWN_BLOCK_TYPE,
        props: { payload: JSON.stringify(raw === void 0 ? null : raw) }
      };
    }
    const id = typeof raw.id === "string" && raw.id.length > 0 ? raw.id : isTop ? idx === 0 && firstFallbackId ? firstFallbackId : assignTopLevel(idx) : assignNested();
    allIds.push(id);
    if (isTop) topLevelIds.push(id);
    const nextChildren = Array.isArray(raw.children) && raw.children.length > 0 ? walk(raw.children, false) : raw.children;
    if (id === raw.id && nextChildren === raw.children) return raw;
    return { ...raw, id, ...nextChildren !== void 0 ? { children: nextChildren } : {} };
  });
  return { blocks: walk(blocks, true), allIds, topLevelIds };
}
function assertUniqueNewIds(doc, newIds, index, excluded) {
  const seen = /* @__PURE__ */ new Set();
  for (const id of newIds) {
    if (seen.has(id)) fail("invalid-operation", `Duplicate block id '${id}'. Use unique ids.`, index, id);
    seen.add(id);
  }
  for (const m of locateBlocks(doc, newIds)) {
    if (excluded && m.pos >= excluded.from && m.pos < excluded.to) continue;
    fail("invalid-operation", `Block id '${m.id}' already exists. Use a unique id.`, index, m.id);
  }
}
function findOperationLedgerState(state) {
  const plugin = state.plugins.find((p) => Boolean(p.spec.noteOperationLedger));
  const st = plugin?.getState(state);
  return st && typeof st.has === "function" ? st : null;
}
function hasOperationBlocks(doc, operationId) {
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === "blockContainer" || node.type.isInGroup("bnBlock")) {
      if (isOperationBlockId(node.attrs.id, operationId)) {
        found = true;
        return false;
      }
      return node.childCount > 1;
    }
    return node.type.name === "blockGroup" || node.type.name === "columnList" || node.type.name === "column";
  });
  return found;
}
function makeLedgerState(entries, limit) {
  const set = /* @__PURE__ */ new Set();
  for (let i = Math.max(0, entries.length - limit); i < entries.length; i++) {
    if (entries[i]) set.add(entries[i]);
  }
  return { has: (id) => set.has(id), ids: () => Array.from(set), get size() {
    return set.size;
  } };
}
function appliedNoteOperations(state) {
  return findOperationLedgerState(state)?.ids() ?? [];
}
function noteOperationLedgerRecord(state) {
  return findOperationLedgerState(state)?.record?.() ?? null;
}
var MAX_IMPORTED_LEDGER_ENTRIES = 1e5;
var MAX_LEDGER_ID_LENGTH = 512;
var RECORD_KEYS = /* @__PURE__ */ new Set(["version", "documentId", "entries", "evicted"]);
var isValidLedgerId = (value) => typeof value === "string" && value.length > 0 && value.length <= MAX_LEDGER_ID_LENGTH;
function validateStrictScope(scope) {
  const keys = isPlainObject(scope) && !Object.getOwnPropertySymbols(scope).length ? Object.getOwnPropertyNames(scope) : null;
  const d = keys?.length === 1 && keys[0] === "documentId" ? Object.getOwnPropertyDescriptor(scope, "documentId") : null;
  if (!d?.enumerable || !isValidId(d.value)) fail("invalid-operation", "Strict mode needs operationId and documentId.");
  return { documentId: d.value };
}
function invalidLedger() {
  throw new NoteDocumentError("invalid-note", "Invalid or unsupported operation ledger. Open without strict mode to preserve it.");
}
function isStrictLedgerObject(value, allowed) {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) return false;
  const descs = Object.getOwnPropertyDescriptors(value);
  for (const key of Object.keys(descs)) {
    const d = descs[key];
    if (!d.enumerable || d.get || d.set || !allowed.has(key)) return false;
  }
  return true;
}
function isStrictLedgerArray(value, maxLength) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > maxLength) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  if (Object.getOwnPropertyNames(value).length !== value.length + 1) return false;
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, i);
    if (!d?.enumerable || d.get || d.set) return false;
  }
  return true;
}
function evictOverflow(entries, limit, filter, copyFilter, evictedIds) {
  if (entries.size <= limit) return filter;
  filter = filter ? copyFilter ? filter.slice() : filter : new Uint8Array(FILTER_BYTES);
  for (const id of entries.keys()) {
    if (entries.size <= limit) break;
    for (const bit of evictionBits(id)) filter[bit >> 3] |= 1 << (bit & 7);
    entries.delete(id);
    evictedIds?.add(id);
  }
  return filter;
}
function readRecord(record, entries, limit) {
  if (!isStrictLedgerObject(record, RECORD_KEYS) || record.version !== 1 || !isValidId(record.documentId) || !isStrictLedgerArray(record.entries, MAX_IMPORTED_LEDGER_ENTRIES)) invalidLedger();
  let filter;
  if (record.evicted !== void 0) {
    if (typeof record.evicted !== "string" || record.evicted.length !== Math.ceil(FILTER_BYTES / 3) * 4) invalidLedger();
    let raw;
    try {
      raw = atob(record.evicted);
    } catch {
      invalidLedger();
    }
    if (raw.length !== FILTER_BYTES || btoa(raw) !== record.evicted) invalidLedger();
    filter = Uint8Array.from(raw, (char) => char.charCodeAt(0));
  }
  const evictedIds = /* @__PURE__ */ new Set();
  for (const entry of record.entries) {
    if (!isStrictLedgerArray(entry, 3) || entry.length < 1) invalidLedger();
    const [id, digest, origin] = entry;
    if (!isValidLedgerId(id) || entries.has(id) || evictedIds.has(id) || entry.length >= 2 && (typeof digest !== "string" || !/^[0-9a-f]{32}$/.test(digest)) || entry.length === 3 && !isValidId(origin)) invalidLedger();
    entries.set(id, {
      digest: entry.length >= 2 ? digest : void 0,
      documentId: entry.length === 3 ? origin : record.documentId
    });
    filter = evictOverflow(entries, limit, filter, false, evictedIds);
  }
  return { filter, evictedIds };
}
function strictLedger(documentId, entries, limit, filter) {
  filter = evictOverflow(entries, limit, filter, true);
  return {
    has: (id) => entries.has(id),
    ids: () => Array.from(entries.keys()),
    get size() {
      return entries.size;
    },
    judge(operationId, operations, doc, target = documentId) {
      const { digest, operations: clean } = canonicalOperations(operations);
      const entry = entries.get(operationId);
      const expected = target !== documentId || !entry?.digest ? documentId : entry.documentId;
      if (target !== expected) return { status: "conflict", reason: "document-mismatch", operationId, expectedDocumentId: expected, actualDocumentId: target };
      if (entry) {
        if (!entry.digest) return { status: "unknown", reason: "legacy-id-only", operationId };
        return digest === entry.digest ? { status: "duplicate" } : { status: "conflict", reason: "payload-mismatch", operationId, expectedDigest: entry.digest, actualDigest: digest };
      }
      if (filter && evictionBits(operationId).every((bit) => filter[bit >> 3] & 1 << (bit & 7))) {
        return { status: "unknown", reason: "ledger-evicted", operationId };
      }
      if (hasOperationBlocks(doc, operationId)) return { status: "unknown", reason: "no-evidence", operationId };
      return { status: "new", digest, operations: clean };
    },
    record: () => ({
      version: 1,
      documentId,
      entries: Array.from(entries, ([id, entry]) => !entry.digest ? [id] : entry.documentId === documentId ? [id, entry.digest] : [id, entry.digest, entry.documentId]),
      ...filter ? { evicted: btoa(String.fromCharCode(...filter)) } : {}
    }),
    add(ids, digests) {
      const next = new Map(entries);
      for (const id of ids) next.set(id, { documentId, digest: digests && Object.hasOwn(digests, id) ? digests[id] : void 0 });
      return strictLedger(documentId, next, limit, filter);
    }
  };
}
function createNoteOperationLedger(options) {
  const limit = options?.limit && Number.isInteger(options.limit) && options.limit > 0 ? options.limit : DEFAULT_LEDGER_LIMIT;
  let initial;
  if (options?.strict !== void 0) {
    const { documentId } = validateStrictScope(options.strict);
    const entries = /* @__PURE__ */ new Map();
    let filter;
    let evictedIds = /* @__PURE__ */ new Set();
    if (options.record !== void 0) {
      ({ filter, evictedIds } = readRecord(options.record, entries, limit));
    }
    if (options.applied !== void 0) {
      if (!isStrictLedgerArray(options.applied, MAX_IMPORTED_LEDGER_ENTRIES)) invalidLedger();
      for (const id of options.applied) {
        if (typeof id !== "string") invalidLedger();
        if (!id) continue;
        if (!isValidLedgerId(id)) invalidLedger();
        if (entries.has(id) || evictedIds.has(id)) continue;
        entries.set(id, { documentId });
        filter = evictOverflow(entries, limit, filter, false, evictedIds);
      }
    }
    initial = strictLedger(documentId, entries, limit, filter);
  } else {
    if (options?.record !== void 0) fail("invalid-operation", "A ledger record requires strict mode.");
    initial = makeLedgerState(options?.applied ?? [], limit);
  }
  const spec = {
    noteOperationLedger: true,
    state: {
      init: () => initial,
      apply(tr, value) {
        const meta = tr.getMeta(OPERATION_META_KEY);
        if (!meta) return value;
        const incoming = [...meta.operationId ? [meta.operationId] : [], ...meta.operationIds ?? []].filter((id) => id && !value.has(id));
        if (!incoming.length) return value;
        return value.add ? value.add(incoming, meta.digests) : makeLedgerState([...value.ids(), ...incoming], limit);
      }
    }
  };
  return new Plugin(spec);
}
function insertNodesAtPlace(tr, schema, nodes, place, index, hint) {
  const rootGroup = tr.doc.firstChild;
  if (!rootGroup || rootGroup.type.name !== "blockGroup") fail("schema-rejected", "Document root lacks blockGroup.", index);
  if ("at" in place) {
    tr.insert(place.at === "start" ? 1 : 1 + rootGroup.content.size, nodes);
    return;
  }
  const targetId = "before" in place ? place.before : "after" in place ? place.after : place.inside;
  let targetPos = -1;
  let targetNode = null;
  if (hint && hint.id === targetId) {
    const mapped = tr.mapping.map(hint.posBefore, 1);
    const cand = mapped >= 0 && mapped <= tr.doc.content.size ? tr.doc.nodeAt(mapped) : null;
    if (cand && (cand.type.name === "blockContainer" || cand.type.isInGroup("bnBlock")) && cand.attrs.id === targetId) {
      targetPos = mapped;
      targetNode = cand;
    }
  }
  if (!targetNode) {
    const found = locateBlocks(tr.doc, [targetId]);
    if (!found.length) fail("block-missing", `Target block '${targetId}' not found.`, index, targetId);
    targetPos = found[0].pos;
    targetNode = found[0].node;
  }
  if ("before" in place) tr.insert(targetPos, nodes);
  else if ("after" in place) tr.insert(targetPos + targetNode.nodeSize, nodes);
  else if (targetNode.childCount > 1 && targetNode.lastChild?.type.name === "blockGroup") tr.insert(targetPos + targetNode.nodeSize - 2, nodes);
  else tr.insert(targetPos + targetNode.nodeSize - 1, schema.nodes.blockGroup.createChecked(null, nodes));
}
function buildInlineFragment(schema, body, text, marks) {
  if (!text) return Fragment.empty;
  const allowed = marks.filter((m) => body.type.allowsMarkType(m.type));
  if (body.type.name === "codeBlock" || !text.includes("\n") || !schema.nodes.hardBreak || !body.type.contentMatch.matchType(schema.nodes.hardBreak)) {
    return Fragment.from(schema.text(text, allowed));
  }
  const parts = text.split("\n");
  const nodes = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i]) nodes.push(schema.text(parts[i], allowed));
    if (i < parts.length - 1) nodes.push(schema.nodes.hardBreak.create());
  }
  return Fragment.from(nodes);
}
function applyUpdate(tr, schema, op, index) {
  const target = locateBlocks(tr.doc, [op.id])[0];
  if (!target) fail("block-missing", `Block '${op.id}' not found.`, index, op.id);
  const body = target.node.firstChild;
  if (!body) fail("schema-rejected", `Block '${op.id}' has no body.`, index, op.id);
  let targetType = body.type;
  if (op.blockType !== void 0 && op.blockType !== body.type.name) {
    const cand = schema.nodes[op.blockType];
    if (!cand || !cand.isInGroup("blockContent") || op.blockType === UNKNOWN_BLOCK_TYPE || body.type.name === UNKNOWN_BLOCK_TYPE || body.type.name === "table" || op.blockType === "table" || body.content.size > 0 && cand.spec.content === "" || !cand.validContent(body.content)) {
      fail("schema-rejected", `Cannot change block '${op.id}' to '${op.blockType}' without dropping content.`, index, op.id);
    }
    targetType = cand;
  }
  if (body.type.name === UNKNOWN_BLOCK_TYPE && op.props) {
    let parsed = {};
    try {
      const obj = JSON.parse(String(body.attrs.payload ?? ""));
      if (isPlainObject(obj)) parsed = obj;
    } catch {
    }
    const nextPayload = JSON.stringify({ ...parsed, props: { ...isPlainObject(parsed.props) ? parsed.props : {}, ...op.props } });
    if (nextPayload === body.attrs.payload) return false;
    tr.setNodeMarkup(target.pos + 1, void 0, { ...body.attrs, payload: nextPayload });
    return true;
  }
  const attrSpec = targetType.spec.attrs ?? {};
  const nextAttrs = {};
  for (const [k, def] of Object.entries(attrSpec)) nextAttrs[k] = k in body.attrs ? body.attrs[k] : def.default;
  let preservedProps = {};
  let preservedKeys;
  if (typeof body.attrs[PRESERVED_PROPS_KEY] === "string" && body.attrs[PRESERVED_PROPS_KEY]) {
    try {
      const p = JSON.parse(body.attrs[PRESERVED_PROPS_KEY]);
      if (isPlainObject(p)) {
        if (isPlainObject(p.props)) preservedProps = { ...p.props };
        if (isPlainObject(p.keys)) preservedKeys = p.keys;
      }
    } catch {
    }
  }
  const blockMeta = getSchemaMeta(getNoteBlockSchema()).blocks.get(targetType.name);
  let preservedTouched = false;
  if (op.props) {
    for (const [k, v] of Object.entries(op.props)) {
      if (v === void 0 || k === PRESERVED_PROPS_KEY) continue;
      if (k in attrSpec) {
        const propMeta = blockMeta?.propSchema[k];
        const defVal = attrSpec[k]?.default;
        const valid = propMeta ? isValidKnownPropValue(propMeta, v) : v !== null && typeof v !== "object" && (defVal === void 0 || (typeof defVal === "boolean" ? typeof v === "boolean" : typeof defVal === "number" ? typeof v === "number" && Number.isFinite(v) : typeof v === "string"));
        if (!valid) {
          fail("schema-rejected", `Invalid value for property '${k}' on block '${op.id}'.`, index, op.id);
        }
        nextAttrs[k] = v;
        if (k in preservedProps) {
          delete preservedProps[k];
          preservedTouched = true;
        }
      } else {
        preservedProps[k] = v;
        preservedTouched = true;
      }
    }
  }
  if (preservedTouched && PRESERVED_PROPS_KEY in attrSpec) {
    const hasP = Object.keys(preservedProps).length > 0;
    const hasK = Boolean(preservedKeys && Object.keys(preservedKeys).length > 0);
    nextAttrs[PRESERVED_PROPS_KEY] = hasP || hasK ? JSON.stringify({ ...hasP ? { props: preservedProps } : {}, ...hasK ? { keys: preservedKeys } : {} }) : "";
  }
  const sameType = targetType === body.type;
  if (sameType && Object.keys(nextAttrs).every((k) => body.attrs[k] === nextAttrs[k])) return false;
  try {
    tr.setNodeMarkup(target.pos + 1, sameType ? void 0 : targetType, nextAttrs);
  } catch (cause) {
    fail("schema-rejected", `Schema rejected update on block '${op.id}'.`, index, op.id, cause);
  }
  return true;
}
function textPlace(block, cell) {
  const body = block.firstChild;
  if (!cell) return body?.isTextblock ? { body, start: 2 } : null;
  const row = body?.type.name === "table" ? body.maybeChild(cell[0]) : null, text = row?.maybeChild(cell[1])?.firstChild;
  if (!text?.isTextblock || row.child(cell[1]).childCount !== 1) return null;
  let start = 5;
  for (let r = 0; r < cell[0]; r++) start += body.child(r).nodeSize;
  for (let c = 0; c < cell[1]; c++) start += row.child(c).nodeSize;
  return { body: text, start };
}
function refuseUnknown(nodes, doc, index) {
  const { blocks } = getSchemaMeta(getNoteBlockSchema());
  const read = (json) => {
    try {
      return JSON.parse(String(json));
    } catch {
      return null;
    }
  };
  const find = (root, found2) => root.descendants((node) => {
    const { payload, [PRESERVED_PROPS_KEY]: preserved } = node.attrs, item = payload ? read(payload) : null;
    if (node.type.name === UNKNOWN_BLOCK_TYPE) {
      const type = isPlainObject(item) && typeof item.type === "string" ? item.type : "";
      found2.set(`${payload}`, blocks.has(type) ? `The content of a '${type}' block has a wrong form.` : `${/^[\w-]{1,40}$/.test(type) ? `'${type}' is no block type` : "A block has no known type"}. Use one of: ${[...blocks.keys()].join(", ")}.`);
    } else if (node.type.name === UNKNOWN_INLINE_TYPE) {
      if (!(isPlainObject(item) && item.type === "text" && item.text === "")) found2.set(`${payload}`, 'An inline item has a wrong form. Use { type: "text", text, styles } or { type: "link", href, content }.');
    } else if (preserved) {
      const props = read(preserved)?.props ?? {}, known = blocks.get(node.type.name)?.knownProps;
      const wrong = Object.keys(props).find((key) => known?.has(key));
      if (wrong) found2.set(`${node.type.name}/${wrong}/${preserved}`, `The property '${wrong}' of a '${node.type.name}' block has a wrong value.`);
    }
  });
  const found = /* @__PURE__ */ new Map();
  for (const node of nodes) {
    find(node, found);
  }
  if (!found.size) return;
  const present = /* @__PURE__ */ new Map();
  find(doc, present);
  for (const [key, message] of found) if (!present.has(key)) fail("schema-rejected", message, index);
}
function applyReplaceText(tr, schema, op, index) {
  const target = locateBlocks(tr.doc, [op.id])[0];
  if (!target) fail("block-missing", `Block '${op.id}' not found.`, index, op.id);
  const place = textPlace(target.node, op.cell);
  if (!place) fail("schema-rejected", target.node.firstChild?.type.name === "table" ? `Block '${op.id}' is a table. Pass 'cell' with a row and a column that it has.` : `Block '${op.id}' is not editable text.`, index, op.id);
  const { body, start } = place;
  const current = extractBlockBodyText(body);
  if (op.to > current.length) fail("text-changed", `Range exceeds length of block '${op.id}'. Re-read and retry.`, index, op.id);
  if (!isGraphemeBoundary(current, op.from) || !isGraphemeBoundary(current, op.to)) {
    fail("grapheme-split", `Offsets split a grapheme cluster in block '${op.id}'.`, index, op.id);
  }
  if (current.slice(op.from, op.to) !== op.expect) {
    fail("text-changed", `Text of block '${op.id}' changed. Re-read and retry.`, index, op.id);
  }
  if (op.expect === op.text) return false;
  const docFrom = target.pos + start + op.from;
  const docTo = target.pos + start + op.to;
  const $start = tr.doc.resolve(docFrom);
  const primary = op.from < op.to ? $start.nodeAfter : $start.nodeBefore;
  const fallback = op.from < op.to ? $start.nodeBefore : $start.nodeAfter;
  const marks = primary?.isText ? primary.marks : fallback?.isText ? fallback.marks : [];
  if (!op.text) tr.delete(docFrom, docTo);
  else tr.replaceWith(docFrom, docTo, buildInlineFragment(schema, body, op.text, marks));
  return true;
}
function locateAllOrFail(doc, ids, index) {
  const uniqueIds = Array.from(new Set(ids));
  const foundIds = /* @__PURE__ */ new Set();
  const matches = locateBlocks(doc, uniqueIds, { topMost: true, foundIds });
  if (foundIds.size !== uniqueIds.length) {
    const missing = uniqueIds.find((id) => !foundIds.has(id)) ?? uniqueIds[0];
    fail("block-missing", `Block '${missing}' not found.`, index, missing);
  }
  return matches;
}
function applyNoteOperations(state, operations, options) {
  if (options?.operationId !== void 0 && !isValidOperationId(options.operationId)) {
    fail("invalid-operation", `Invalid operationId: must be a non-empty string of at most ${MAX_OPERATION_ID_LENGTH} characters.`);
  }
  if (options?.author !== void 0) validateAuthor(options.author);
  validateOperationsStatic(operations);
  const operationId = options?.operationId;
  const strict = options?.strict === void 0 ? void 0 : validateStrictScope(options.strict);
  if (strict !== void 0 && !operationId) fail("invalid-operation", "Strict mode needs operationId and documentId.");
  const ledger = operationId ? findOperationLedgerState(state) : null;
  let digests;
  if (operationId && (strict || ledger?.judge)) {
    const verdict = ledger?.judge?.(operationId, operations, state.doc, strict?.documentId);
    if (!verdict) return { status: "unknown", reason: "no-ledger", operationId };
    if (verdict.status === "new") {
      digests = { [operationId]: verdict.digest };
      operations = verdict.operations;
      validateOperationsStatic(operations);
    } else if (strict || verdict.status === "duplicate") return verdict;
    else fail("invalid-operation", "Operation refused by strict ledger. Pass strict for details.");
  } else if (operations.length && operationId && (ledger?.has(operationId) || hasOperationBlocks(state.doc, operationId))) {
    return { status: "duplicate" };
  }
  if (!operations.length) return { status: "unchanged" };
  const fallbackNewId = options?.newId ?? defaultBlockId;
  let topBase = 0;
  let nestedSeq = 0;
  const assignNested = () => operationId ? `${operationId}/n${nestedSeq++}` : fallbackNewId();
  const { schema } = state;
  const blockSchema = getNoteBlockSchema();
  const tr = closeHistory(state.tr).setTime(0);
  const touched = [];
  const touchedSet = /* @__PURE__ */ new Set();
  const addTouched = (id) => {
    if (!touchedSet.has(id)) {
      touchedSet.add(id);
      touched.push(id);
    }
  };
  const toNodes = (blocks, index) => {
    const report = { unknownBlockIds: [], unknownInline: 0, preservedPropBlockIds: [] };
    const nodes = blocks.map((block) => {
      try {
        return blockToNodeLossless(block, schema, report, assignNested, blockSchema);
      } catch (cause) {
        fail("schema-rejected", "Schema rejected block.", index, typeof block.id === "string" ? block.id : null, cause);
      }
    });
    if (report.unknownBlockIds.length || report.unknownInline || report.preservedPropBlockIds.length) refuseUnknown(nodes, tr.doc, index);
    return nodes;
  };
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    if (op.type === "insert") {
      const base = topBase;
      topBase += op.blocks.length;
      const prep = assignIdsAndCollect(op.blocks, (idx) => operationId ? `${operationId}/${base + idx}` : fallbackNewId(), assignNested);
      assertUniqueNewIds(tr.doc, prep.allIds, i);
      insertNodesAtPlace(tr, schema, toNodes(prep.blocks, i), op.place, i);
      prep.topLevelIds.forEach(addTouched);
    } else if (op.type === "replace") {
      const target = locateBlocks(tr.doc, [op.id])[0];
      if (!target) fail("block-missing", `Block '${op.id}' not found.`, i, op.id);
      const base = topBase;
      topBase += op.blocks.length;
      const prep = assignIdsAndCollect(op.blocks, (idx) => operationId ? `${operationId}/${base + idx}` : fallbackNewId(), assignNested, op.id);
      assertUniqueNewIds(tr.doc, prep.allIds, i, { from: target.pos, to: target.pos + target.node.nodeSize });
      tr.replaceWith(target.pos, target.pos + target.node.nodeSize, toNodes(prep.blocks, i));
      prep.topLevelIds.forEach(addTouched);
    } else if (op.type === "update") {
      if (applyUpdate(tr, schema, op, i)) addTouched(op.id);
    } else if (op.type === "replaceText") {
      if (applyReplaceText(tr, schema, op, i)) addTouched(op.id);
    } else if (op.type === "remove") {
      const matches = locateAllOrFail(tr.doc, op.ids, i);
      const rootGroup = tr.doc.firstChild;
      if (!rootGroup || rootGroup.type.name !== "blockGroup") fail("schema-rejected", "Document root lacks blockGroup.", i);
      const topCount = matches.filter((m) => m.parent === rootGroup).length;
      if (rootGroup.childCount > 0 && topCount === rootGroup.childCount) {
        const fbId = operationId ? `${operationId}/${topBase++}` : fallbackNewId();
        tr.replaceWith(1, 1 + rootGroup.content.size, schema.nodes.blockContainer.createChecked({ id: fbId }, schema.nodes.paragraph.createChecked()));
      } else {
        applyBlockDeletions(tr, matches);
      }
    } else {
      const matches = locateAllOrFail(tr.doc, op.ids, i);
      let hint;
      if (!("at" in op.place)) {
        const anchorId = "before" in op.place ? op.place.before : "after" in op.place ? op.place.after : op.place.inside;
        const anchor = locateBlocks(tr.doc, [anchorId])[0];
        if (!anchor) fail("block-missing", `Move target '${anchorId}' not found.`, i, anchorId);
        for (const m of matches) {
          if (anchor.pos >= m.pos && anchor.pos < m.pos + m.node.nodeSize) {
            fail("invalid-operation", `Cannot move block '${m.id}' into itself.`, i, m.id);
          }
        }
        hint = { id: anchor.id, posBefore: anchor.pos };
      } else {
        const rootGroup = tr.doc.firstChild;
        if (rootGroup && matches.length === rootGroup.childCount && matches.every((m) => m.parent === rootGroup)) continue;
      }
      const movedNodes = matches.map((m) => m.node);
      applyBlockDeletions(tr, matches);
      insertNodesAtPlace(tr, schema, movedNodes, op.place, i, hint);
      matches.forEach((m) => addTouched(m.id));
    }
  }
  if (!tr.docChanged) return { status: "unchanged" };
  try {
    checkChangedRanges(tr);
  } catch (cause) {
    fail("schema-rejected", "Resulting document failed schema validation.", -1, null, cause);
  }
  if (operationId || options?.author) {
    tr.setMeta(OPERATION_META_KEY, {
      ...operationId ? { operationId } : {},
      ...digests ? { digests } : {},
      ...options?.author ? { author: options.author } : {}
    });
  }
  return { status: "applied", transaction: tr, blockIds: touched };
}
export {
  DEFAULT_LEDGER_LIMIT,
  MAX_ID_LENGTH,
  MAX_INSERTED_BLOCKS,
  MAX_OPERATIONS,
  MAX_OPERATION_CHARS,
  MAX_OPERATION_ID_LENGTH,
  OPERATION_META_KEY,
  appliedNoteOperations,
  applyNoteOperations,
  assignIdsAndCollect,
  createNoteOperationLedger,
  findOperationLedgerState,
  hasOperationBlocks,
  hasUnpairedSurrogate,
  isGraphemeBoundary,
  isValidId,
  isValidOperationId,
  measureJsonChars,
  noteOperationLedgerRecord,
  textPlace,
  validateAuthor,
  validateOperationsStatic,
  validatePlace,
  validateStrictScope
};
