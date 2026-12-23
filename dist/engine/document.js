// src/engine/document.ts
import { blockToNode, nodeToBlock } from "@blocknote/core";
import { defaultBlockId, getNoteBlockSchema } from "../block-actions.js";
import { NoteDocumentError } from "./errors.js";
import {
  PRESERVED_PROPS_KEY,
  PRESERVED_STYLES_KEY,
  UNKNOWN_BLOCK_TYPE,
  UNKNOWN_INLINE_TYPE
} from "./placeholders.js";
import { noteSchema } from "./schema.js";
var NOTE_FORMAT = "open-note-editor/note";
var NOTE_SCHEMA_VERSION = 1;
var STANDARD_BLOCK_KEYS = /* @__PURE__ */ new Set(["id", "type", "props", "content", "children"]);
var TEXT_INLINE_KEYS = /* @__PURE__ */ new Set(["type", "text", "styles"]);
var LINK_INLINE_KEYS = /* @__PURE__ */ new Set(["type", "href", "content"]);
var TABLE_CONTENT_KEYS = /* @__PURE__ */ new Set(["type", "columnWidths", "headerRows", "headerCols", "rows"]);
var TABLE_CELL_KEYS = /* @__PURE__ */ new Set(["type", "content", "props"]);
var TABLE_CELL_PROP_KEYS = /* @__PURE__ */ new Set(["colspan", "rowspan", "backgroundColor", "textColor", "textAlignment"]);
var schemaMetaCache = /* @__PURE__ */ new WeakMap();
var decodedBlockCache = /* @__PURE__ */ new WeakMap();
function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function getSchemaMeta(blockSchema) {
  const cached = schemaMetaCache.get(blockSchema);
  if (cached) return cached;
  const blocks = /* @__PURE__ */ new Map();
  const rawBlockSpecs = blockSchema.blockSpecs ?? {};
  for (const [type, spec] of Object.entries(rawBlockSpecs)) {
    if (type === UNKNOWN_BLOCK_TYPE) continue;
    const config = spec?.config ?? spec;
    const propSchema = config?.propSchema ?? {};
    const knownProps = /* @__PURE__ */ new Set();
    for (const key of Object.keys(propSchema)) {
      if (key !== PRESERVED_PROPS_KEY) knownProps.add(key);
    }
    const content = config?.content ?? "inline";
    blocks.set(type, { content, knownProps, propSchema });
  }
  const styles = /* @__PURE__ */ new Map();
  const rawStyleSpecs = blockSchema.styleSpecs ?? {};
  for (const [name, spec] of Object.entries(rawStyleSpecs)) {
    if (name === PRESERVED_STYLES_KEY) continue;
    const propSchema = spec?.config?.propSchema ?? spec?.propSchema;
    styles.set(name, propSchema === "string" ? "string" : "boolean");
  }
  const meta = { blocks, styles };
  schemaMetaCache.set(blockSchema, meta);
  return meta;
}
function parseJsonObject(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
function restoreInlineItem(item) {
  if (!isPlainObject(item)) return item;
  if (item.type === UNKNOWN_INLINE_TYPE && isPlainObject(item.props) && typeof item.props.payload === "string") {
    try {
      return JSON.parse(item.props.payload);
    } catch {
      return item;
    }
  }
  if (item.type === "text" && isPlainObject(item.styles) && PRESERVED_STYLES_KEY in item.styles) {
    const nextStyles = {};
    for (const [k, v] of Object.entries(item.styles)) {
      if (k !== PRESERVED_STYLES_KEY) nextStyles[k] = v;
    }
    const rawPreserved = item.styles[PRESERVED_STYLES_KEY];
    if (typeof rawPreserved === "string" && rawPreserved) {
      const parsed = parseJsonObject(rawPreserved);
      if (parsed) Object.assign(nextStyles, parsed);
    }
    return { ...item, styles: nextStyles };
  }
  if (item.type === "link" && Array.isArray(item.content)) {
    let changed = false;
    const nextContent = item.content.map((child) => {
      const restored = restoreInlineItem(child);
      if (restored !== child) changed = true;
      return restored;
    });
    return changed ? { ...item, content: nextContent } : item;
  }
  return item;
}
function restoreInlineArray(items) {
  let changed = false;
  const out = new Array(items.length);
  for (let i = 0; i < items.length; i++) {
    const restored = restoreInlineItem(items[i]);
    if (restored !== items[i]) changed = true;
    out[i] = restored;
  }
  return changed ? out : null;
}
function restoreTableContent(content) {
  if (content.type !== "tableContent" || !Array.isArray(content.rows)) return content;
  let rowsChanged = false;
  const nextRows = content.rows.map((row) => {
    if (!isPlainObject(row) || !Array.isArray(row.cells)) return row;
    let cellsChanged = false;
    const nextCells = row.cells.map((cell) => {
      if (Array.isArray(cell)) {
        const restored = restoreInlineArray(cell);
        if (restored) {
          cellsChanged = true;
          return restored;
        }
        return cell;
      }
      if (isPlainObject(cell) && Array.isArray(cell.content)) {
        const restored = restoreInlineArray(cell.content);
        if (restored) {
          cellsChanged = true;
          return { ...cell, content: restored };
        }
      }
      return cell;
    });
    if (!cellsChanged) return row;
    rowsChanged = true;
    return { ...row, cells: nextCells };
  });
  return rowsChanged ? { ...content, rows: nextRows } : content;
}
function decodeNoteBlock(raw) {
  if (!isPlainObject(raw)) return raw;
  if (raw.type === UNKNOWN_BLOCK_TYPE) {
    const payload = isPlainObject(raw.props) && typeof raw.props.payload === "string" ? raw.props.payload : "";
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      parsed = { type: "unknown" };
    }
    if (!isPlainObject(parsed)) {
      return parsed;
    }
    const decoded = {};
    if (typeof raw.id === "string" && raw.id) decoded.id = raw.id;
    Object.assign(decoded, parsed);
    if (!("children" in parsed)) {
      decoded.children = Array.isArray(raw.children) ? raw.children.map(decodeNoteBlock) : [];
    }
    return decoded;
  }
  let propsChanged = false;
  let extraKeys = null;
  let nextProps = raw.props;
  if (isPlainObject(raw.props) && PRESERVED_PROPS_KEY in raw.props) {
    propsChanged = true;
    nextProps = {};
    for (const [k, v] of Object.entries(raw.props)) {
      if (k !== PRESERVED_PROPS_KEY) nextProps[k] = v;
    }
    const rawPreserved = raw.props[PRESERVED_PROPS_KEY];
    if (typeof rawPreserved === "string" && rawPreserved) {
      const parsed = parseJsonObject(rawPreserved);
      if (parsed) {
        if (isPlainObject(parsed.props)) Object.assign(nextProps, parsed.props);
        if (isPlainObject(parsed.keys)) extraKeys = parsed.keys;
      }
    }
  }
  let nextContent = raw.content;
  if (Array.isArray(raw.content)) {
    const restored = restoreInlineArray(raw.content);
    if (restored) nextContent = restored;
  } else if (isPlainObject(raw.content) && raw.content.type === "tableContent") {
    nextContent = restoreTableContent(raw.content);
  }
  let nextChildren = raw.children;
  if (Array.isArray(raw.children) && raw.children.length > 0) {
    let childChanged = false;
    const mapped = new Array(raw.children.length);
    for (let i = 0; i < raw.children.length; i++) {
      const decodedChild = decodeNoteBlock(raw.children[i]);
      if (decodedChild !== raw.children[i]) childChanged = true;
      mapped[i] = decodedChild;
    }
    if (childChanged) nextChildren = mapped;
  }
  if (!propsChanged && !extraKeys && nextContent === raw.content && nextChildren === raw.children) {
    return raw;
  }
  const out = { ...raw };
  if (propsChanged) out.props = nextProps;
  if (nextContent !== raw.content) out.content = nextContent;
  if (nextChildren !== raw.children) out.children = nextChildren;
  if (extraKeys) Object.assign(out, extraKeys);
  return out;
}
function hasOnlyKeys(obj, allowed) {
  for (const key in obj) {
    if (!allowed.has(key)) return false;
  }
  return true;
}
function isValidKnownPropValue(spec, value) {
  if (!spec) return false;
  if (value === null || typeof value === "object") return false;
  if (spec.type === "boolean" || typeof spec.default === "boolean") return typeof value === "boolean";
  if (spec.type === "number" || typeof spec.default === "number") {
    return typeof value === "number" && Number.isFinite(value);
  }
  if (typeof spec.default === "string") return typeof value === "string";
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}
function encodeTextItem(item, meta, report) {
  if (!hasOnlyKeys(item, TEXT_INLINE_KEYS) || typeof item.text !== "string") {
    report.unknownInline++;
    return { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } };
  }
  const styles = item.styles;
  if (styles !== void 0 && !isPlainObject(styles)) {
    report.unknownInline++;
    return { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } };
  }
  if (item.text.length === 0) {
    if (styles && Object.keys(styles).length > 0) {
      report.unknownInline++;
      return { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } };
    }
    return item;
  }
  if (!styles) return item;
  let hasExtra = false;
  for (const key in styles) {
    const kind = meta.styles.get(key);
    const val = styles[key];
    if (!kind || (kind === "boolean" ? val !== true : typeof val !== "string" || val.length === 0)) {
      hasExtra = true;
      break;
    }
  }
  if (!hasExtra) return item;
  const knownStyles = {};
  const extraStyles = {};
  for (const [key, val] of Object.entries(styles)) {
    if (val === void 0) continue;
    const kind = meta.styles.get(key);
    if (kind && (kind === "boolean" ? val === true : typeof val === "string" && val.length > 0)) {
      knownStyles[key] = val;
    } else {
      extraStyles[key] = val;
    }
  }
  if (Object.keys(extraStyles).length > 0) {
    knownStyles[PRESERVED_STYLES_KEY] = JSON.stringify(extraStyles);
  }
  return { type: "text", text: item.text, styles: knownStyles };
}
function encodeLinkItem(item, meta, report) {
  if (!hasOnlyKeys(item, LINK_INLINE_KEYS) || typeof item.href !== "string") {
    report.unknownInline++;
    return { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } };
  }
  const content = item.content;
  if (typeof content === "string") {
    if (content.length === 0) {
      report.unknownInline++;
      return { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } };
    }
    return item;
  }
  if (!Array.isArray(content) || content.length === 0) {
    report.unknownInline++;
    return { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } };
  }
  let changed = false;
  let totalText = 0;
  const nextContent = new Array(content.length);
  for (let i = 0; i < content.length; i++) {
    const child = content[i];
    if (typeof child === "string") {
      totalText += child.length;
      nextContent[i] = child;
      continue;
    }
    if (!isPlainObject(child) || child.type !== "text" || !hasOnlyKeys(child, TEXT_INLINE_KEYS) || typeof child.text !== "string" || child.text.length === 0) {
      report.unknownInline++;
      return { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } };
    }
    if (child.styles !== void 0 && !isPlainObject(child.styles)) {
      report.unknownInline++;
      return { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } };
    }
    totalText += child.text.length;
    const encoded = encodeTextItem(child, meta, report);
    if (encoded !== child) changed = true;
    nextContent[i] = encoded;
  }
  if (totalText === 0) {
    report.unknownInline++;
    return { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } };
  }
  return changed ? { type: "link", href: item.href, content: nextContent } : item;
}
function encodeInlineArray(items, meta, report) {
  let changed = false;
  const out = new Array(items.length);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (typeof item === "string") {
      out[i] = item;
      continue;
    }
    if (!isPlainObject(item)) {
      report.unknownInline++;
      out[i] = { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } };
      changed = true;
      continue;
    }
    let encoded;
    if (item.type === "text") {
      encoded = encodeTextItem(item, meta, report);
    } else if (item.type === "link") {
      encoded = encodeLinkItem(item, meta, report);
    } else {
      report.unknownInline++;
      encoded = { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } };
    }
    if (encoded !== item) changed = true;
    out[i] = encoded;
  }
  return changed ? out : items;
}
function encodeTableContent(content, meta, report) {
  if (!isPlainObject(content) || content.type !== "tableContent") return null;
  if (!hasOnlyKeys(content, TABLE_CONTENT_KEYS)) return null;
  if (!Array.isArray(content.rows) || content.rows.length === 0) return null;
  if (content.columnWidths !== void 0) {
    if (!Array.isArray(content.columnWidths)) return null;
    for (const w of content.columnWidths) {
      if (w !== null && w !== void 0 && (typeof w !== "number" || !Number.isFinite(w))) return null;
    }
  }
  if (content.headerRows !== void 0 && (!Number.isInteger(content.headerRows) || content.headerRows < 0 || content.headerRows > content.rows.length)) {
    return null;
  }
  if (content.headerCols !== void 0 && (!Number.isInteger(content.headerCols) || content.headerCols < 0)) {
    return null;
  }
  let rowsChanged = false;
  const nextRows = new Array(content.rows.length);
  for (let r = 0; r < content.rows.length; r++) {
    const row = content.rows[r];
    if (!isPlainObject(row) || !Array.isArray(row.cells) || row.cells.length === 0) return null;
    for (const k in row) {
      if (k !== "cells") return null;
    }
    let cellsChanged = false;
    const nextCells = new Array(row.cells.length);
    for (let c = 0; c < row.cells.length; c++) {
      const cell = row.cells[c];
      if (typeof cell === "string") {
        nextCells[c] = cell;
        continue;
      }
      if (Array.isArray(cell)) {
        const encoded = encodeInlineArray(cell, meta, report);
        if (encoded !== cell) cellsChanged = true;
        nextCells[c] = encoded;
        continue;
      }
      if (isPlainObject(cell) && cell.type === "tableCell" && hasOnlyKeys(cell, TABLE_CELL_KEYS)) {
        if (cell.props !== void 0) {
          if (!isPlainObject(cell.props) || !hasOnlyKeys(cell.props, TABLE_CELL_PROP_KEYS)) return null;
          for (const [pk, pv] of Object.entries(cell.props)) {
            if (pv === void 0) continue;
            if (pk === "colspan" || pk === "rowspan") {
              if (!Number.isInteger(pv) || pv < 1) return null;
            } else if (typeof pv !== "string") {
              return null;
            }
          }
        }
        if (cell.content === void 0 || typeof cell.content === "string") {
          nextCells[c] = cell;
          continue;
        }
        if (Array.isArray(cell.content)) {
          const encoded = encodeInlineArray(cell.content, meta, report);
          if (encoded !== cell.content) {
            cellsChanged = true;
            nextCells[c] = { ...cell, content: encoded };
          } else {
            nextCells[c] = cell;
          }
          continue;
        }
      }
      return null;
    }
    if (cellsChanged) {
      rowsChanged = true;
      nextRows[r] = { cells: nextCells };
    } else {
      nextRows[r] = row;
    }
  }
  return rowsChanged ? { ...content, rows: nextRows } : content;
}
function isPlainCodeContent(content) {
  if (content === void 0 || typeof content === "string") return true;
  if (!Array.isArray(content)) return false;
  for (let i = 0; i < content.length; i++) {
    const item = content[i];
    if (typeof item === "string") continue;
    if (!isPlainObject(item) || item.type !== "text" || typeof item.text !== "string") return false;
    if (!hasOnlyKeys(item, TEXT_INLINE_KEYS)) return false;
    if (item.styles !== void 0) {
      if (!isPlainObject(item.styles) || Object.keys(item.styles).length > 0) return false;
    }
  }
  return true;
}
function wrapAsUnknownBlock(restored, meta, report, newId) {
  if (!isPlainObject(restored)) {
    const id2 = newId();
    report.unknownBlockIds.push(id2);
    return {
      id: id2,
      type: UNKNOWN_BLOCK_TYPE,
      props: { payload: JSON.stringify(restored === void 0 ? null : restored) }
    };
  }
  const id = typeof restored.id === "string" && restored.id.length > 0 ? restored.id : newId();
  const hasArrayChildren = Array.isArray(restored.children);
  const payloadObj = {};
  for (const [key, value] of Object.entries(restored)) {
    if (key === "id") continue;
    if (key === "children" && (hasArrayChildren || value === void 0)) continue;
    payloadObj[key] = value;
  }
  const encodedChildren = hasArrayChildren && restored.children.length > 0 ? encodeBlockList(restored.children, meta, report, newId) : void 0;
  report.unknownBlockIds.push(id);
  return {
    id,
    type: UNKNOWN_BLOCK_TYPE,
    props: { payload: JSON.stringify(payloadObj) },
    ...encodedChildren ? { children: encodedChildren } : {}
  };
}
function encodeOneBlock(input, meta, report, newId) {
  const restored = decodeNoteBlock(input);
  if (!isPlainObject(restored)) {
    return wrapAsUnknownBlock(restored, meta, report, newId);
  }
  const type = restored.type;
  const spec = typeof type === "string" ? meta.blocks.get(type) : void 0;
  if (!spec) {
    return wrapAsUnknownBlock(restored, meta, report, newId);
  }
  if (restored.props !== void 0 && !isPlainObject(restored.props)) {
    return wrapAsUnknownBlock(restored, meta, report, newId);
  }
  if (restored.children !== void 0 && !Array.isArray(restored.children)) {
    return wrapAsUnknownBlock(restored, meta, report, newId);
  }
  let nextContent = restored.content;
  const inlineBefore = report.unknownInline;
  if (spec.content === "none") {
    if (restored.content !== void 0) {
      return wrapAsUnknownBlock(restored, meta, report, newId);
    }
  } else if (spec.content === "plain") {
    if (!isPlainCodeContent(restored.content)) {
      return wrapAsUnknownBlock(restored, meta, report, newId);
    }
  } else if (spec.content === "inline") {
    if (restored.content !== void 0 && typeof restored.content !== "string") {
      if (!Array.isArray(restored.content)) {
        return wrapAsUnknownBlock(restored, meta, report, newId);
      }
      nextContent = encodeInlineArray(restored.content, meta, report);
    }
  } else if (spec.content === "table") {
    const encodedTable = encodeTableContent(restored.content, meta, report);
    if (!encodedTable) {
      report.unknownInline = inlineBefore;
      return wrapAsUnknownBlock(restored, meta, report, newId);
    }
    nextContent = encodedTable;
  }
  let hasExtraKeys = false;
  for (const key in restored) {
    if (!STANDARD_BLOCK_KEYS.has(key)) {
      hasExtraKeys = true;
      break;
    }
  }
  let hasExtraProps = false;
  const rawProps = restored.props;
  if (rawProps) {
    for (const key in rawProps) {
      const value = rawProps[key];
      if (value === void 0) continue;
      if (!spec.knownProps.has(key) || !isValidKnownPropValue(spec.propSchema[key], value)) {
        hasExtraProps = true;
        break;
      }
    }
  }
  let nextChildren = restored.children;
  if (Array.isArray(restored.children) && restored.children.length > 0) {
    nextChildren = encodeBlockList(restored.children, meta, report, newId);
  }
  const hasId = typeof restored.id === "string" && restored.id.length > 0;
  if (hasId && !hasExtraKeys && !hasExtraProps && nextContent === restored.content && nextChildren === restored.children && restored === input) {
    return input;
  }
  const id = hasId ? restored.id : newId();
  const knownProps = {};
  const extraProps = {};
  if (rawProps) {
    for (const [key, value] of Object.entries(rawProps)) {
      if (value === void 0) continue;
      if (spec.knownProps.has(key) && isValidKnownPropValue(spec.propSchema[key], value)) {
        knownProps[key] = value;
      } else {
        extraProps[key] = value;
      }
    }
  }
  const extraKeys = {};
  if (hasExtraKeys) {
    for (const [key, value] of Object.entries(restored)) {
      if (!STANDARD_BLOCK_KEYS.has(key) && value !== void 0) {
        extraKeys[key] = value;
      }
    }
  }
  if (hasExtraProps || hasExtraKeys) {
    report.preservedPropBlockIds.push(id);
    const preserved = {};
    if (hasExtraProps) preserved.props = extraProps;
    if (hasExtraKeys) preserved.keys = extraKeys;
    knownProps[PRESERVED_PROPS_KEY] = JSON.stringify(preserved);
  }
  const out = {
    id,
    type,
    ...rawProps || hasExtraProps || hasExtraKeys ? { props: knownProps } : {},
    ...nextContent !== void 0 ? { content: nextContent } : {},
    ...nextChildren !== void 0 ? { children: nextChildren } : {}
  };
  return out;
}
function encodeBlockList(blocks, meta, report, newId) {
  let changed = false;
  const out = new Array(blocks.length);
  for (let i = 0; i < blocks.length; i++) {
    const encoded = encodeOneBlock(blocks[i], meta, report, newId);
    if (encoded !== blocks[i]) changed = true;
    out[i] = encoded;
  }
  return changed ? out : blocks;
}
function encodeNoteBlocks(blocks, blockSchema = getNoteBlockSchema(), newId = defaultBlockId) {
  const meta = getSchemaMeta(blockSchema);
  const report = {
    unknownBlockIds: [],
    unknownInline: 0,
    preservedPropBlockIds: []
  };
  const encoded = encodeBlockList(blocks, meta, report, newId);
  return { blocks: encoded, report };
}
function blockToNodeLossless(rawInput, schema, report, newId = defaultBlockId, blockSchema = getNoteBlockSchema()) {
  const meta = getSchemaMeta(blockSchema);
  const localReport = report ?? {
    unknownBlockIds: [],
    unknownInline: 0,
    preservedPropBlockIds: []
  };
  const encoded = encodeOneBlock(rawInput, meta, localReport, newId);
  try {
    const node = blockToNode(encoded, schema);
    if (encoded !== rawInput) node.check();
    return node;
  } catch {
    if (!schema.nodes[UNKNOWN_BLOCK_TYPE]) {
      throw new NoteDocumentError(
        "invalid-note",
        "Block content is incompatible with this schema and no unknownBlock placeholder is installed."
      );
    }
    const restored = decodeNoteBlock(rawInput);
    const fallback = wrapAsUnknownBlock(restored, meta, localReport, newId);
    if (fallback.id) {
      const idx = localReport.preservedPropBlockIds.indexOf(fallback.id);
      if (idx >= 0) localReport.preservedPropBlockIds.splice(idx, 1);
    }
    const fallbackNode = blockToNode(fallback, schema);
    fallbackNode.check();
    return fallbackNode;
  }
}
function migrateNote(file, to, migrations) {
  if (!isPlainObject(file) || file.format !== NOTE_FORMAT || !Number.isInteger(file.schemaVersion) || file.schemaVersion < 1 || !Array.isArray(file.blocks)) {
    throw new NoteDocumentError(
      "invalid-note",
      "Expected a valid NoteFile with format 'open-note-editor/note', integer schemaVersion >= 1, and a blocks array."
    );
  }
  if (!Number.isInteger(to) || to < 1) {
    throw new NoteDocumentError("invalid-note", "Target schemaVersion must be a positive integer.");
  }
  if (file.schemaVersion === to) {
    return { ...file, blocks: [...file.blocks] };
  }
  const byFrom = /* @__PURE__ */ new Map();
  for (const migration of migrations) {
    if (!migration || !Number.isInteger(migration.from) || migration.from < 1 || typeof migration.up !== "function" || typeof migration.down !== "function") {
      throw new NoteDocumentError("invalid-note", "Each migration must specify integer from >= 1, up(), and down().");
    }
    byFrom.set(migration.from, migration);
  }
  let version = file.schemaVersion;
  let blocks = file.blocks;
  const direction = to > version ? 1 : -1;
  while (version !== to) {
    const stepFrom = direction === 1 ? version : version - 1;
    const migration = byFrom.get(stepFrom);
    if (!migration) {
      throw new NoteDocumentError(
        "migration-missing",
        `Missing migration step between schema version ${stepFrom} and ${stepFrom + 1}. Provide a migration with from: ${stepFrom}.`
      );
    }
    let next;
    try {
      next = direction === 1 ? migration.up(blocks) : migration.down(blocks);
    } catch (cause) {
      throw new NoteDocumentError(
        "migration-failed",
        `Migration from version ${version} to ${version + direction} threw an error. Inspect the migration function.`,
        { cause }
      );
    }
    if (!Array.isArray(next)) {
      throw new NoteDocumentError(
        "migration-failed",
        `Migration from version ${version} to ${version + direction} did not return a blocks array.`
      );
    }
    blocks = next;
    version += direction;
  }
  return {
    ...file,
    schemaVersion: to,
    blocks
  };
}
function openNote(input, options) {
  const targetVersion = options?.schemaVersion ?? NOTE_SCHEMA_VERSION;
  if (!Number.isInteger(targetVersion) || targetVersion < 1) {
    throw new NoteDocumentError("invalid-note", "options.schemaVersion must be a positive integer.");
  }
  let sourceVersion = NOTE_SCHEMA_VERSION;
  let blocks;
  let fileInput = null;
  if (Array.isArray(input)) {
    blocks = input;
  } else if (isPlainObject(input)) {
    if (input.format !== NOTE_FORMAT) {
      throw new NoteDocumentError(
        "invalid-note",
        `Unsupported note format. Expected format '${NOTE_FORMAT}'.`
      );
    }
    if (!Number.isInteger(input.schemaVersion) || input.schemaVersion < 1) {
      throw new NoteDocumentError("invalid-note", "NoteFile.schemaVersion must be a positive integer.");
    }
    if (!Array.isArray(input.blocks)) {
      throw new NoteDocumentError("invalid-note", "NoteFile.blocks must be an array.");
    }
    if (input.appliedOperations !== void 0 && (!Array.isArray(input.appliedOperations) || !input.appliedOperations.every((id) => typeof id === "string"))) {
      throw new NoteDocumentError("invalid-note", "NoteFile.appliedOperations must be an array of strings.");
    }
    sourceVersion = input.schemaVersion;
    blocks = input.blocks;
    fileInput = input;
  } else {
    throw new NoteDocumentError(
      "invalid-note",
      "Expected a NoteFile object or an array of blocks."
    );
  }
  let migrated = null;
  let newerThanReader = false;
  let effectiveVersion = sourceVersion;
  if (sourceVersion < targetVersion) {
    const fileToMigrate = fileInput ?? {
      format: NOTE_FORMAT,
      schemaVersion: sourceVersion,
      blocks
    };
    const migratedFile = migrateNote(fileToMigrate, targetVersion, options?.migrations ?? []);
    blocks = migratedFile.blocks;
    migrated = [sourceVersion, targetVersion];
    effectiveVersion = targetVersion;
  } else if (sourceVersion > targetVersion) {
    newerThanReader = true;
  }
  const schema = noteSchema();
  const blockSchema = getNoteBlockSchema();
  const newId = options?.newId ?? defaultBlockId;
  const encodeReport = {
    unknownBlockIds: [],
    unknownInline: 0,
    preservedPropBlockIds: []
  };
  const contentBlocks = blocks.length > 0 ? blocks : [{ id: newId(), type: "paragraph" }];
  const nodes = new Array(contentBlocks.length);
  for (let i = 0; i < contentBlocks.length; i++) {
    nodes[i] = blockToNodeLossless(contentBlocks[i], schema, encodeReport, newId, blockSchema);
  }
  const group = schema.nodes.blockGroup.createChecked(null, nodes);
  const doc = schema.topNodeType.createChecked(null, group);
  return {
    doc,
    report: {
      schemaVersion: effectiveVersion,
      migrated,
      newerThanReader,
      unknownBlockIds: encodeReport.unknownBlockIds,
      unknownInline: encodeReport.unknownInline,
      preservedPropBlockIds: encodeReport.preservedPropBlockIds
    }
  };
}
function noteBlocks(doc) {
  const group = doc.firstChild;
  if (!group) return [];
  const count = group.childCount;
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const child = group.child(i);
    let decoded = decodedBlockCache.get(child);
    if (decoded === void 0) {
      const raw = nodeToBlock(child, doc);
      decoded = decodeNoteBlock(raw);
      decodedBlockCache.set(child, decoded);
    }
    out[i] = decoded;
  }
  return out;
}
function extractBlockBodyText(body) {
  let text = "";
  body.content.forEach((inline) => {
    if (inline.isText) text += inline.text;
    else if (inline.type.name === "hardBreak") text += "\n";
    else if (inline.isInline && inline.isAtom) text += "\uFFFC";
  });
  return text;
}
var DEFAULT_FIND_LIMIT = 1e4;
function findNoteText(doc, query, options) {
  if (!query) return [];
  const limit = options?.limit !== void 0 ? Math.max(0, options.limit) : DEFAULT_FIND_LIMIT;
  if (limit === 0) return [];
  const caseSensitive = options?.caseSensitive === true;
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];
  const results = [];
  const searchTextblock = (blockId, body, contentStart) => {
    const raw = extractBlockBodyText(body);
    if (!raw) return;
    const haystack = caseSensitive ? raw : raw.toLowerCase();
    if (haystack.length === raw.length) {
      let idx2 = 0;
      while (results.length < limit) {
        const found = haystack.indexOf(needle, idx2);
        if (found === -1) break;
        results.push({
          blockId,
          from: found,
          to: found + needle.length,
          pos: contentStart + found
        });
        idx2 = found + needle.length;
      }
      return;
    }
    const offsets = [];
    let lowered = "";
    for (let i = 0; i < raw.length; i++) {
      const folded = raw[i].toLowerCase();
      for (let k = 0; k < folded.length; k++) offsets.push(i);
      lowered += folded;
    }
    offsets.push(raw.length);
    let idx = 0;
    while (results.length < limit) {
      const found = lowered.indexOf(needle, idx);
      if (found === -1) break;
      const from = offsets[found];
      const to = offsets[found + needle.length];
      results.push({ blockId, from, to, pos: contentStart + from });
      idx = found + needle.length;
    }
  };
  doc.descendants((node, pos) => {
    if (results.length >= limit) return false;
    if (node.type.name !== "blockContainer") return true;
    const blockId = typeof node.attrs.id === "string" ? node.attrs.id : "";
    const body = node.firstChild;
    if (blockId && body) {
      if (body.isTextblock) {
        searchTextblock(blockId, body, pos + 2);
      } else if (body.type.name === "table") {
        body.descendants((cellNode, relPos) => {
          if (results.length >= limit) return false;
          if (cellNode.isTextblock) {
            searchTextblock(blockId, cellNode, pos + 2 + relPos + 1);
            return false;
          }
          return true;
        });
      }
    }
    return node.childCount > 1;
  });
  return results;
}
export {
  NOTE_FORMAT,
  NOTE_SCHEMA_VERSION,
  blockToNodeLossless,
  decodeNoteBlock,
  encodeNoteBlocks,
  extractBlockBodyText,
  findNoteText,
  migrateNote,
  noteBlocks,
  openNote
};
