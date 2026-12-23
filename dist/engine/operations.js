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
import { blockToNodeLossless, extractBlockBodyText } from "./document.js";
import { NoteOperationError } from "./errors.js";
import { PRESERVED_PROPS_KEY, UNKNOWN_BLOCK_TYPE } from "./placeholders.js";
var OPERATION_META_KEY = "openNoteEditorOperation";
var MAX_OPERATIONS = 1e3;
var MAX_INSERTED_BLOCKS = 2e3;
var MAX_OPERATION_CHARS = 1e6;
var MAX_ID_LENGTH = 200;
var DEFAULT_LEDGER_LIMIT = 1e4;
var INSERT_KEYS = /* @__PURE__ */ new Set(["type", "place", "blocks"]);
var REPLACE_KEYS = /* @__PURE__ */ new Set(["type", "id", "blocks"]);
var UPDATE_KEYS = /* @__PURE__ */ new Set(["type", "id", "blockType", "props"]);
var REPLACE_TEXT_KEYS = /* @__PURE__ */ new Set(["type", "id", "from", "to", "expect", "text"]);
var REMOVE_KEYS = /* @__PURE__ */ new Set(["type", "ids"]);
var MOVE_KEYS = /* @__PURE__ */ new Set(["type", "ids", "place"]);
var graphemes = /* @__PURE__ */ new Intl.Segmenter(void 0, { granularity: "grapheme" });
function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function hasOnlyKeys(obj, allowed) {
  for (const key in obj) {
    if (!allowed.has(key)) return false;
  }
  return true;
}
function isValidId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH;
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
    const code = text.charCodeAt(i);
    if (code >= 55296 && code <= 56319) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 56320 && next <= 57343) {
        i++;
      } else {
        return true;
      }
    } else if (code >= 56320 && code <= 57343) {
      return true;
    }
  }
  return false;
}
function countBlocksAndChars(blocks, counters) {
  for (let i = 0; i < blocks.length; i++) {
    const raw = blocks[i];
    counters.blocks++;
    if (counters.blocks > MAX_INSERTED_BLOCKS) return;
    if (!isPlainObject(raw)) {
      counters.chars += String(raw ?? "").length;
      continue;
    }
    if (typeof raw.content === "string") {
      counters.chars += raw.content.length;
    } else if (Array.isArray(raw.content)) {
      for (const item of raw.content) {
        if (typeof item === "string") counters.chars += item.length;
        else if (isPlainObject(item)) {
          if (typeof item.text === "string") counters.chars += item.text.length;
          else if (typeof item.content === "string") counters.chars += item.content.length;
          else if (Array.isArray(item.content)) {
            for (const sub of item.content) {
              if (typeof sub === "string") counters.chars += sub.length;
              else if (isPlainObject(sub) && typeof sub.text === "string") counters.chars += sub.text.length;
            }
          }
        }
      }
    } else if (isPlainObject(raw.content)) {
      counters.chars += JSON.stringify(raw.content).length;
    }
    if (counters.chars > MAX_OPERATION_CHARS) return;
    if (Array.isArray(raw.children) && raw.children.length > 0) {
      countBlocksAndChars(raw.children, counters);
      if (counters.blocks > MAX_INSERTED_BLOCKS || counters.chars > MAX_OPERATION_CHARS) return;
    }
  }
}
function validatePlace(place, index) {
  if (!isPlainObject(place)) {
    throw new NoteOperationError("invalid-operation", "Operation place must be an object with one target key.", { index });
  }
  const keys = Object.keys(place);
  if (keys.length !== 1) {
    throw new NoteOperationError("invalid-operation", "Operation place must have exactly one of before, after, inside, or at.", { index });
  }
  const key = keys[0];
  if (key === "at") {
    if (place.at !== "start" && place.at !== "end") {
      throw new NoteOperationError("invalid-operation", "Operation place.at must be 'start' or 'end'.", { index });
    }
    return place;
  }
  if (key === "before" || key === "after" || key === "inside") {
    if (!isValidId(place[key])) {
      throw new NoteOperationError("invalid-operation", `Operation place.${key} must be a non-empty id up to ${MAX_ID_LENGTH} characters.`, { index });
    }
    return place;
  }
  throw new NoteOperationError("invalid-operation", `Unknown operation place key '${key}'. Use before, after, inside, or at.`, { index });
}
function validateAuthor(author) {
  if (!isPlainObject(author)) {
    throw new NoteOperationError("invalid-operation", "Author must be an object with kind ('person' | 'agent') and id.");
  }
  for (const key in author) {
    if (key !== "kind" && key !== "id" && key !== "name") {
      throw new NoteOperationError("invalid-operation", `Unknown author key '${key}'. Only kind, id, and name are allowed.`);
    }
  }
  if (author.kind !== "person" && author.kind !== "agent") {
    throw new NoteOperationError("invalid-operation", "Author.kind must be 'person' or 'agent'.");
  }
  if (!isValidId(author.id)) {
    throw new NoteOperationError("invalid-operation", `Author.id must be a non-empty string up to ${MAX_ID_LENGTH} characters.`);
  }
  if (author.name !== void 0 && (typeof author.name !== "string" || author.name.length > MAX_ID_LENGTH)) {
    throw new NoteOperationError("invalid-operation", `Author.name must be a string up to ${MAX_ID_LENGTH} characters.`);
  }
  return author;
}
function validateOperationsStatic(operations, counters = { blocks: 0, chars: 0 }) {
  if (!Array.isArray(operations)) {
    throw new NoteOperationError("invalid-operation", "Operations must be an array.");
  }
  if (operations.length > MAX_OPERATIONS) {
    throw new NoteOperationError("too-large", `Too many operations (${operations.length}). Limit is ${MAX_OPERATIONS} per call.`);
  }
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    if (!isPlainObject(op) || typeof op.type !== "string") {
      throw new NoteOperationError("invalid-operation", "Each operation must be an object with a string type.", { index: i });
    }
    switch (op.type) {
      case "insert": {
        if (!hasOnlyKeys(op, INSERT_KEYS)) {
          throw new NoteOperationError("invalid-operation", "Insert operation contains an unknown key. Allowed: type, place, blocks.", { index: i });
        }
        validatePlace(op.place, i);
        if (!Array.isArray(op.blocks) || op.blocks.length === 0) {
          throw new NoteOperationError("invalid-operation", "Insert operation requires a non-empty blocks array.", { index: i });
        }
        validateInsertedBlockIds(op.blocks, i);
        countBlocksAndChars(op.blocks, counters);
        break;
      }
      case "replace": {
        if (!hasOnlyKeys(op, REPLACE_KEYS)) {
          throw new NoteOperationError("invalid-operation", "Replace operation contains an unknown key. Allowed: type, id, blocks.", { index: i });
        }
        if (!isValidId(op.id)) {
          throw new NoteOperationError("invalid-operation", `Replace id must be a non-empty string up to ${MAX_ID_LENGTH} characters.`, { index: i });
        }
        if (!Array.isArray(op.blocks) || op.blocks.length === 0) {
          throw new NoteOperationError("invalid-operation", "Replace operation requires a non-empty blocks array.", { index: i, blockId: op.id });
        }
        validateInsertedBlockIds(op.blocks, i);
        countBlocksAndChars(op.blocks, counters);
        break;
      }
      case "update": {
        if (!hasOnlyKeys(op, UPDATE_KEYS)) {
          throw new NoteOperationError("invalid-operation", "Update operation contains an unknown key. Allowed: type, id, blockType, props.", { index: i });
        }
        if (!isValidId(op.id)) {
          throw new NoteOperationError("invalid-operation", `Update id must be a non-empty string up to ${MAX_ID_LENGTH} characters.`, { index: i });
        }
        if (op.blockType !== void 0 && (typeof op.blockType !== "string" || !op.blockType)) {
          throw new NoteOperationError("invalid-operation", "Update blockType must be a non-empty string when provided.", { index: i, blockId: op.id });
        }
        if (op.props !== void 0 && !isPlainObject(op.props)) {
          throw new NoteOperationError("invalid-operation", "Update props must be a plain object when provided.", { index: i, blockId: op.id });
        }
        if (op.blockType === void 0 && op.props === void 0) {
          throw new NoteOperationError("invalid-operation", "Update operation must provide blockType or props.", { index: i, blockId: op.id });
        }
        break;
      }
      case "replaceText": {
        if (!hasOnlyKeys(op, REPLACE_TEXT_KEYS)) {
          throw new NoteOperationError("invalid-operation", "replaceText operation contains an unknown key. Allowed: type, id, from, to, expect, text.", { index: i });
        }
        if (!isValidId(op.id)) {
          throw new NoteOperationError("invalid-operation", `replaceText id must be a non-empty string up to ${MAX_ID_LENGTH} characters.`, { index: i });
        }
        if (!Number.isInteger(op.from) || !Number.isInteger(op.to) || op.from < 0 || op.to < op.from) {
          throw new NoteOperationError("invalid-operation", "replaceText requires non-negative integer offsets with from <= to.", { index: i, blockId: op.id });
        }
        if (typeof op.expect !== "string" || typeof op.text !== "string") {
          throw new NoteOperationError("invalid-operation", "replaceText requires string expect and text fields.", { index: i, blockId: op.id });
        }
        counters.chars += op.text.length;
        break;
      }
      case "remove": {
        if (!hasOnlyKeys(op, REMOVE_KEYS)) {
          throw new NoteOperationError("invalid-operation", "Remove operation contains an unknown key. Allowed: type, ids.", { index: i });
        }
        if (!Array.isArray(op.ids) || op.ids.length === 0 || !op.ids.every(isValidId)) {
          throw new NoteOperationError("invalid-operation", `Remove ids must be a non-empty array of ids up to ${MAX_ID_LENGTH} characters.`, { index: i });
        }
        break;
      }
      case "move": {
        if (!hasOnlyKeys(op, MOVE_KEYS)) {
          throw new NoteOperationError("invalid-operation", "Move operation contains an unknown key. Allowed: type, ids, place.", { index: i });
        }
        if (!Array.isArray(op.ids) || op.ids.length === 0 || !op.ids.every(isValidId)) {
          throw new NoteOperationError("invalid-operation", `Move ids must be a non-empty array of ids up to ${MAX_ID_LENGTH} characters.`, { index: i });
        }
        validatePlace(op.place, i);
        break;
      }
      default:
        throw new NoteOperationError("invalid-operation", `Unknown operation type '${String(op.type)}'.`, { index: i });
    }
    if (counters.blocks > MAX_INSERTED_BLOCKS) {
      throw new NoteOperationError("too-large", `Inserted block limit (${MAX_INSERTED_BLOCKS}) exceeded. Split into smaller batches.`, { index: i });
    }
    if (counters.chars > MAX_OPERATION_CHARS) {
      throw new NoteOperationError("too-large", `Character limit (${MAX_OPERATION_CHARS}) exceeded. Split into smaller batches.`, { index: i });
    }
  }
}
function validateInsertedBlockIds(blocks, index) {
  for (const raw of blocks) {
    if (!isPlainObject(raw)) continue;
    if (raw.id !== void 0 && !isValidId(raw.id)) {
      throw new NoteOperationError("invalid-operation", `Block id must be a non-empty string up to ${MAX_ID_LENGTH} characters.`, { index });
    }
    if (Array.isArray(raw.children)) validateInsertedBlockIds(raw.children, index);
  }
}
function assignIdsAndCollect(blocks, assignId, firstExplicitFallbackId) {
  const allIds = [];
  const topLevelIds = [];
  const walk = (list, isTopLevel) => list.map((raw, idx) => {
    if (!isPlainObject(raw)) {
      const assigned = assignId();
      allIds.push(assigned);
      if (isTopLevel) topLevelIds.push(assigned);
      return raw;
    }
    let id;
    if (typeof raw.id === "string" && raw.id.length > 0) {
      id = raw.id;
    } else if (isTopLevel && idx === 0 && firstExplicitFallbackId) {
      id = firstExplicitFallbackId;
    } else {
      id = assignId();
    }
    allIds.push(id);
    if (isTopLevel) topLevelIds.push(id);
    const nextChildren = Array.isArray(raw.children) && raw.children.length > 0 ? walk(raw.children, false) : raw.children;
    if (id === raw.id && nextChildren === raw.children) {
      return raw;
    }
    return {
      ...raw,
      id,
      ...nextChildren !== void 0 ? { children: nextChildren } : {}
    };
  });
  const prepared = walk(blocks, true);
  return { blocks: prepared, allIds, topLevelIds };
}
function assertUniqueNewIds(doc, newIds, index, excludedRange) {
  const seen = /* @__PURE__ */ new Set();
  for (const id of newIds) {
    if (seen.has(id)) {
      throw new NoteOperationError("invalid-operation", `Duplicate block id '${id}' in operation.`, { index, blockId: id });
    }
    seen.add(id);
  }
  const existing = locateBlocks(doc, newIds);
  for (const match of existing) {
    if (excludedRange && match.pos >= excludedRange.from && match.pos < excludedRange.to) continue;
    throw new NoteOperationError("invalid-operation", `Block id '${match.id}' already exists in the document. Use a unique id.`, {
      index,
      blockId: match.id
    });
  }
}
function findOperationLedgerState(state) {
  const plugin = state.plugins.find((p) => Boolean(p.spec.noteOperationLedger));
  if (!plugin) return null;
  const pluginState = plugin.getState(state);
  return pluginState && typeof pluginState.has === "function" ? pluginState : null;
}
function hasOperationPrefixInDoc(doc, operationId) {
  const prefix = `${operationId}/`;
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === "blockContainer" || node.type.isInGroup("bnBlock")) {
      const id = node.attrs.id;
      if (typeof id === "string" && id.startsWith(prefix)) {
        found = true;
        return false;
      }
      return node.childCount > 1;
    }
    return node.type.name === "blockGroup" || node.type.name === "columnList" || node.type.name === "column";
  });
  return found;
}
function createLedgerState(entries, limit) {
  const set = /* @__PURE__ */ new Set();
  const start = Math.max(0, entries.length - limit);
  for (let i = start; i < entries.length; i++) {
    if (entries[i]) set.add(entries[i]);
  }
  return {
    has: (id) => set.has(id),
    ids: () => Array.from(set),
    get size() {
      return set.size;
    }
  };
}
function addToLedger(prev, ids, limit) {
  let needsUpdate = false;
  for (const id of ids) {
    if (id && !prev.has(id)) {
      needsUpdate = true;
      break;
    }
  }
  if (!needsUpdate) return prev;
  const merged = prev.ids();
  for (const id of ids) {
    if (id && !prev.has(id)) merged.push(id);
  }
  return createLedgerState(merged, limit);
}
function createNoteOperationLedger(options) {
  const limit = options?.limit !== void 0 && Number.isInteger(options.limit) && options.limit > 0 ? options.limit : DEFAULT_LEDGER_LIMIT;
  const initialApplied = options?.applied ?? [];
  const spec = {
    noteOperationLedger: true,
    state: {
      init() {
        return createLedgerState(initialApplied, limit);
      },
      apply(tr, value) {
        const meta = tr.getMeta(OPERATION_META_KEY);
        if (!meta) return value;
        const incoming = [];
        if (typeof meta.operationId === "string" && meta.operationId) incoming.push(meta.operationId);
        if (Array.isArray(meta.operationIds)) {
          for (const id of meta.operationIds) {
            if (typeof id === "string" && id) incoming.push(id);
          }
        }
        return incoming.length ? addToLedger(value, incoming, limit) : value;
      }
    }
  };
  return new Plugin(spec);
}
function insertNodesAtPlace(tr, schema, nodes, place, index, hintedAnchor) {
  const rootGroup = tr.doc.firstChild;
  if (!rootGroup || rootGroup.type.name !== "blockGroup") {
    throw new NoteOperationError("schema-rejected", "Document root does not contain a blockGroup.", { index });
  }
  if ("at" in place) {
    if (place.at === "start") {
      tr.insert(1, nodes);
    } else {
      tr.insert(1 + rootGroup.content.size, nodes);
    }
    return;
  }
  const targetId = "before" in place ? place.before : "after" in place ? place.after : place.inside;
  let targetPos = -1;
  let targetNode = null;
  if (hintedAnchor && hintedAnchor.id === targetId) {
    const mapped = tr.mapping.map(hintedAnchor.posBefore, 1);
    const candidate = mapped >= 0 && mapped <= tr.doc.content.size ? tr.doc.nodeAt(mapped) : null;
    if (candidate && (candidate.type.name === "blockContainer" || candidate.type.isInGroup("bnBlock")) && candidate.attrs.id === targetId) {
      targetPos = mapped;
      targetNode = candidate;
    }
  }
  if (!targetNode) {
    const found = locateBlocks(tr.doc, [targetId]);
    if (!found.length) {
      throw new NoteOperationError("block-missing", `Target block '${targetId}' does not exist.`, { index, blockId: targetId });
    }
    targetPos = found[0].pos;
    targetNode = found[0].node;
  }
  if ("before" in place) {
    tr.insert(targetPos, nodes);
  } else if ("after" in place) {
    tr.insert(targetPos + targetNode.nodeSize, nodes);
  } else {
    if (targetNode.childCount > 1 && targetNode.lastChild?.type.name === "blockGroup") {
      tr.insert(targetPos + targetNode.nodeSize - 2, nodes);
    } else {
      const childGroup = schema.nodes.blockGroup.createChecked(null, nodes);
      tr.insert(targetPos + targetNode.nodeSize - 1, childGroup);
    }
  }
}
function buildInlineFragment(schema, body, text, marks) {
  if (!text) return Fragment.empty;
  const allowedMarks = marks.filter((m) => body.type.allowsMarkType(m.type));
  if (body.type.name === "codeBlock" || !text.includes("\n") || !schema.nodes.hardBreak || !body.type.contentMatch.matchType(schema.nodes.hardBreak)) {
    return Fragment.from(schema.text(text, allowedMarks));
  }
  const parts = text.split("\n");
  const nodes = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].length > 0) nodes.push(schema.text(parts[i], allowedMarks));
    if (i < parts.length - 1) nodes.push(schema.nodes.hardBreak.create());
  }
  return Fragment.from(nodes);
}
function applyUpdateOperation(tr, schema, op, index) {
  const found = locateBlocks(tr.doc, [op.id]);
  if (!found.length) {
    throw new NoteOperationError("block-missing", `Block '${op.id}' does not exist.`, { index, blockId: op.id });
  }
  const target = found[0];
  const body = target.node.firstChild;
  if (!body) {
    throw new NoteOperationError("schema-rejected", `Block '${op.id}' has no body node.`, { index, blockId: op.id });
  }
  let targetType = body.type;
  if (op.blockType !== void 0 && op.blockType !== body.type.name) {
    const candidateType = schema.nodes[op.blockType];
    if (!candidateType || !candidateType.isInGroup("blockContent") || op.blockType === UNKNOWN_BLOCK_TYPE) {
      throw new NoteOperationError("schema-rejected", `Block type '${op.blockType}' is not a valid block type in this schema.`, {
        index,
        blockId: op.id
      });
    }
    if (body.type.name === UNKNOWN_BLOCK_TYPE) {
      throw new NoteOperationError("schema-rejected", "Cannot change the blockType of an unsupported placeholder block without replacing it.", {
        index,
        blockId: op.id
      });
    }
    if (body.type.name === "table" || op.blockType === "table") {
      throw new NoteOperationError("schema-rejected", "Cannot convert to or from a table with update; use replace instead.", {
        index,
        blockId: op.id
      });
    }
    if (body.content.size > 0 && candidateType.spec.content === "") {
      throw new NoteOperationError("schema-rejected", `Changing block '${op.id}' to '${op.blockType}' would drop its content. Clear or replace it instead.`, {
        index,
        blockId: op.id
      });
    }
    if (!candidateType.validContent(body.content)) {
      throw new NoteOperationError("schema-rejected", `Content of block '${op.id}' is not compatible with block type '${op.blockType}'.`, {
        index,
        blockId: op.id
      });
    }
    targetType = candidateType;
  }
  if (body.type.name === UNKNOWN_BLOCK_TYPE && op.props) {
    const rawPayload = String(body.attrs.payload ?? "");
    let parsed = {};
    try {
      const obj = JSON.parse(rawPayload);
      if (isPlainObject(obj)) parsed = obj;
    } catch {
    }
    const existingProps = isPlainObject(parsed.props) ? parsed.props : {};
    const nextPayload = JSON.stringify({ ...parsed, props: { ...existingProps, ...op.props } });
    if (nextPayload === rawPayload) return false;
    tr.setNodeMarkup(target.pos + 1, void 0, { ...body.attrs, payload: nextPayload });
    return true;
  }
  const attrSpec = targetType.spec.attrs ?? {};
  const nextAttrs = {};
  for (const [k, def] of Object.entries(attrSpec)) {
    nextAttrs[k] = k in body.attrs ? body.attrs[k] : def.default;
  }
  let preservedPropsObj = {};
  let preservedKeysObj;
  if (typeof body.attrs[PRESERVED_PROPS_KEY] === "string" && body.attrs[PRESERVED_PROPS_KEY]) {
    try {
      const parsed = JSON.parse(body.attrs[PRESERVED_PROPS_KEY]);
      if (isPlainObject(parsed)) {
        if (isPlainObject(parsed.props)) preservedPropsObj = { ...parsed.props };
        if (isPlainObject(parsed.keys)) preservedKeysObj = { ...parsed.keys };
      }
    } catch {
    }
  }
  let preservedTouched = false;
  if (op.props) {
    for (const [k, v] of Object.entries(op.props)) {
      if (v === void 0) continue;
      if (k !== PRESERVED_PROPS_KEY && k in attrSpec) {
        const defVal = attrSpec[k]?.default;
        const typeMatches = v !== null && typeof v !== "object" && (defVal === void 0 || (typeof defVal === "boolean" ? typeof v === "boolean" : typeof defVal === "number" ? typeof v === "number" && Number.isFinite(v) : typeof v === "string"));
        if (typeMatches) {
          nextAttrs[k] = v;
          if (k in preservedPropsObj) {
            delete preservedPropsObj[k];
            preservedTouched = true;
          }
          continue;
        }
      }
      if (k !== PRESERVED_PROPS_KEY) {
        preservedPropsObj[k] = v;
        preservedTouched = true;
      }
    }
  }
  if (preservedTouched && PRESERVED_PROPS_KEY in attrSpec) {
    const hasProps = Object.keys(preservedPropsObj).length > 0;
    const hasKeys = Boolean(preservedKeysObj && Object.keys(preservedKeysObj).length > 0);
    nextAttrs[PRESERVED_PROPS_KEY] = hasProps || hasKeys ? JSON.stringify({
      ...hasProps ? { props: preservedPropsObj } : {},
      ...hasKeys ? { keys: preservedKeysObj } : {}
    }) : "";
  }
  const sameType = targetType === body.type;
  let attrsChanged = !sameType;
  if (sameType) {
    for (const key of Object.keys(nextAttrs)) {
      if (body.attrs[key] !== nextAttrs[key]) {
        attrsChanged = true;
        break;
      }
    }
  }
  if (!attrsChanged) return false;
  try {
    tr.setNodeMarkup(target.pos + 1, sameType ? void 0 : targetType, nextAttrs);
  } catch (cause) {
    throw new NoteOperationError("schema-rejected", `Schema rejected update on block '${op.id}'.`, {
      index,
      blockId: op.id,
      cause
    });
  }
  return true;
}
function applyReplaceTextOperation(tr, schema, op, index) {
  const found = locateBlocks(tr.doc, [op.id]);
  if (!found.length) {
    throw new NoteOperationError("block-missing", `Block '${op.id}' does not exist.`, { index, blockId: op.id });
  }
  const target = found[0];
  const body = target.node.firstChild;
  if (!body || !body.isTextblock) {
    throw new NoteOperationError("schema-rejected", `Block '${op.id}' does not have editable text content.`, {
      index,
      blockId: op.id
    });
  }
  const currentText = extractBlockBodyText(body);
  if (op.to > currentText.length) {
    throw new NoteOperationError("text-changed", `Text range [${op.from}, ${op.to}] exceeds current block length (${currentText.length}).`, {
      index,
      blockId: op.id
    });
  }
  if (!isGraphemeBoundary(currentText, op.from) || !isGraphemeBoundary(currentText, op.to)) {
    throw new NoteOperationError("grapheme-split", `Offsets [${op.from}, ${op.to}] split a grapheme cluster in block '${op.id}'. Align offsets to grapheme boundaries.`, {
      index,
      blockId: op.id
    });
  }
  if (currentText.slice(op.from, op.to) !== op.expect) {
    throw new NoteOperationError("text-changed", `Block '${op.id}' text no longer matches expected text. Re-read the block and retry.`, {
      index,
      blockId: op.id
    });
  }
  if (op.expect === op.text) return false;
  const docFrom = target.pos + 2 + op.from;
  const docTo = target.pos + 2 + op.to;
  const $start = tr.doc.resolve(docFrom);
  let marks = [];
  if (op.from < op.to) {
    if ($start.nodeAfter?.isText) marks = $start.nodeAfter.marks;
    else if ($start.nodeBefore?.isText) marks = $start.nodeBefore.marks;
  } else {
    if ($start.nodeBefore?.isText) marks = $start.nodeBefore.marks;
    else if ($start.nodeAfter?.isText) marks = $start.nodeAfter.marks;
  }
  if (op.text.length === 0) {
    tr.delete(docFrom, docTo);
  } else {
    const fragment = buildInlineFragment(schema, body, op.text, marks);
    tr.replaceWith(docFrom, docTo, fragment);
  }
  return true;
}
function applyRemoveOperation(tr, schema, op, index, assignId) {
  const uniqueIds = Array.from(new Set(op.ids));
  const foundIds = /* @__PURE__ */ new Set();
  const matches = locateBlocks(tr.doc, uniqueIds, { topMost: true, foundIds });
  if (foundIds.size !== uniqueIds.length) {
    const missing = uniqueIds.find((id) => !foundIds.has(id)) ?? uniqueIds[0];
    throw new NoteOperationError("block-missing", `Block '${missing}' does not exist.`, { index, blockId: missing });
  }
  const rootGroup = tr.doc.firstChild;
  if (!rootGroup || rootGroup.type.name !== "blockGroup") {
    throw new NoteOperationError("schema-rejected", "Document root does not contain a blockGroup.", { index });
  }
  let topLevelMatches = 0;
  for (const m of matches) {
    if (m.parent === rootGroup) topLevelMatches++;
  }
  if (rootGroup.childCount > 0 && topLevelMatches === rootGroup.childCount) {
    const fresh = schema.nodes.blockContainer.createChecked(
      { id: assignId() },
      schema.nodes.paragraph.createChecked()
    );
    tr.replaceWith(1, 1 + rootGroup.content.size, fresh);
    return;
  }
  applyBlockDeletions(tr, matches);
}
function applyMoveOperation(tr, schema, op, index) {
  const uniqueIds = Array.from(new Set(op.ids));
  const foundIds = /* @__PURE__ */ new Set();
  const matches = locateBlocks(tr.doc, uniqueIds, { topMost: true, foundIds });
  if (foundIds.size !== uniqueIds.length) {
    const missing = uniqueIds.find((id) => !foundIds.has(id)) ?? uniqueIds[0];
    throw new NoteOperationError("block-missing", `Block '${missing}' does not exist.`, { index, blockId: missing });
  }
  let anchorHint;
  if (!("at" in op.place)) {
    const anchorId = "before" in op.place ? op.place.before : "after" in op.place ? op.place.after : op.place.inside;
    const anchorMatches = locateBlocks(tr.doc, [anchorId]);
    if (!anchorMatches.length) {
      throw new NoteOperationError("block-missing", `Move target block '${anchorId}' does not exist.`, {
        index,
        blockId: anchorId
      });
    }
    const anchor = anchorMatches[0];
    for (const m of matches) {
      if (anchor.pos >= m.pos && anchor.pos < m.pos + m.node.nodeSize) {
        throw new NoteOperationError(
          "invalid-operation",
          `Cannot move block '${m.id}' relative to itself or inside its own subtree.`,
          { index, blockId: m.id }
        );
      }
    }
    anchorHint = { id: anchor.id, posBefore: anchor.pos };
  } else {
    const rootGroup = tr.doc.firstChild;
    if (rootGroup && rootGroup.type.name === "blockGroup") {
      let topLevelCount = 0;
      for (const m of matches) {
        if (m.parent === rootGroup) topLevelCount++;
      }
      if (topLevelCount === rootGroup.childCount && matches.length === topLevelCount) {
        return [];
      }
    }
  }
  const movedNodes = matches.map((m) => m.node);
  applyBlockDeletions(tr, matches);
  insertNodesAtPlace(tr, schema, movedNodes, op.place, index, anchorHint);
  return matches.map((m) => m.id);
}
function applyNoteOperations(state, operations, options) {
  if (options?.operationId !== void 0 && !isValidId(options.operationId)) {
    throw new NoteOperationError("invalid-operation", `operationId must be a non-empty string up to ${MAX_ID_LENGTH} characters.`);
  }
  if (options?.author !== void 0) {
    validateAuthor(options.author);
  }
  validateOperationsStatic(operations);
  if (operations.length === 0) {
    return { status: "unchanged" };
  }
  const operationId = options?.operationId;
  if (operationId) {
    const ledger = findOperationLedgerState(state);
    if (ledger?.has(operationId) || hasOperationPrefixInDoc(state.doc, operationId)) {
      return { status: "duplicate" };
    }
  }
  const fallbackNewId = options?.newId ?? defaultBlockId;
  let opSeq = 0;
  const assignId = () => operationId ? `${operationId}/${opSeq++}` : fallbackNewId();
  const { schema } = state;
  const blockSchema = getNoteBlockSchema();
  const tr = closeHistory(state.tr);
  const touchedBlockIds = [];
  const touchedSet = /* @__PURE__ */ new Set();
  const addTouched = (id) => {
    if (!touchedSet.has(id)) {
      touchedSet.add(id);
      touchedBlockIds.push(id);
    }
  };
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    switch (op.type) {
      case "insert": {
        const prepared = assignIdsAndCollect(op.blocks, assignId);
        assertUniqueNewIds(tr.doc, prepared.allIds, i);
        const nodes = prepared.blocks.map((block) => {
          try {
            return blockToNodeLossless(block, schema, void 0, assignId, blockSchema);
          } catch (cause) {
            throw new NoteOperationError("schema-rejected", "Schema rejected an inserted block.", {
              index: i,
              blockId: typeof block.id === "string" ? block.id : null,
              cause
            });
          }
        });
        insertNodesAtPlace(tr, schema, nodes, op.place, i);
        for (const id of prepared.topLevelIds) addTouched(id);
        break;
      }
      case "replace": {
        const found = locateBlocks(tr.doc, [op.id]);
        if (!found.length) {
          throw new NoteOperationError("block-missing", `Block '${op.id}' does not exist.`, { index: i, blockId: op.id });
        }
        const target = found[0];
        const prepared = assignIdsAndCollect(op.blocks, assignId, op.id);
        assertUniqueNewIds(tr.doc, prepared.allIds, i, { from: target.pos, to: target.pos + target.node.nodeSize });
        const nodes = prepared.blocks.map((block) => {
          try {
            return blockToNodeLossless(block, schema, void 0, assignId, blockSchema);
          } catch (cause) {
            throw new NoteOperationError("schema-rejected", "Schema rejected a replacement block.", {
              index: i,
              blockId: typeof block.id === "string" ? block.id : op.id,
              cause
            });
          }
        });
        tr.replaceWith(target.pos, target.pos + target.node.nodeSize, nodes);
        for (const id of prepared.topLevelIds) addTouched(id);
        break;
      }
      case "update": {
        if (applyUpdateOperation(tr, schema, op, i)) {
          addTouched(op.id);
        }
        break;
      }
      case "replaceText": {
        if (applyReplaceTextOperation(tr, schema, op, i)) {
          addTouched(op.id);
        }
        break;
      }
      case "remove": {
        applyRemoveOperation(tr, schema, op, i, assignId);
        break;
      }
      case "move": {
        const movedIds = applyMoveOperation(tr, schema, op, i);
        for (const id of movedIds) addTouched(id);
        break;
      }
    }
  }
  if (!tr.docChanged) {
    return { status: "unchanged" };
  }
  try {
    checkChangedRanges(tr);
  } catch (cause) {
    throw new NoteOperationError("schema-rejected", "Resulting document failed schema validation.", { cause });
  }
  if (operationId || options?.author) {
    const meta = {
      ...operationId ? { operationId } : {},
      ...options?.author ? { author: options.author } : {}
    };
    tr.setMeta(OPERATION_META_KEY, meta);
  }
  return {
    status: "applied",
    transaction: tr,
    blockIds: touchedBlockIds
  };
}
export {
  DEFAULT_LEDGER_LIMIT,
  MAX_ID_LENGTH,
  MAX_INSERTED_BLOCKS,
  MAX_OPERATIONS,
  MAX_OPERATION_CHARS,
  OPERATION_META_KEY,
  applyNoteOperations,
  createNoteOperationLedger,
  findOperationLedgerState,
  hasOperationPrefixInDoc,
  hasUnpairedSurrogate,
  isGraphemeBoundary,
  isValidId,
  validateAuthor,
  validateOperationsStatic,
  validatePlace
};
