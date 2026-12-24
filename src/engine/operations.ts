import { closeHistory } from "@tiptap/pm/history"
import { Fragment, type Mark, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model"
import { Plugin, type EditorState, type PluginSpec, type Transaction } from "@tiptap/pm/state"
import {
  applyBlockDeletions,
  checkChangedRanges,
  defaultBlockId,
  getNoteBlockSchema,
  locateBlocks,
} from "../block-actions.ts"
import { blockToNodeLossless, extractBlockBodyText, getSchemaMeta, isValidKnownPropValue, type NoteBlock } from "./document.ts"
import { hasOnlyKeys, isPlainObject, NoteOperationError, type NoteOperationErrorCode } from "./errors.ts"
import { isOperationBlockId, OPERATION_META_KEY } from "../operation-id.ts"
import { PRESERVED_PROPS_KEY, UNKNOWN_BLOCK_TYPE, UNKNOWN_INLINE_TYPE } from "./placeholders.ts"

export { OPERATION_META_KEY }
export const MAX_OPERATIONS = 1_000
export const MAX_INSERTED_BLOCKS = 2_000
export const MAX_OPERATION_CHARS = 1_000_000
export const MAX_ID_LENGTH = 200
export const MAX_OPERATION_ID_LENGTH = 180
export const DEFAULT_LEDGER_LIMIT = 10_000

export type NotePlace = { before: string } | { after: string } | { inside: string } | { at: "start" | "end" }

export type NoteOperation =
  | { type: "insert"; place: NotePlace; blocks: NoteBlock[] }
  | { type: "replace"; id: string; blocks: NoteBlock[] }
  | { type: "update"; id: string; blockType?: string; props?: Record<string, unknown> }
  /** `cell` is the row and the column in a table, both from 0, as in `content.rows[row].cells[column]`. */
  | { type: "replaceText"; id: string; cell?: [number, number]; from: number; to: number; expect: string; text: string }
  | { type: "remove"; ids: string[] }
  | { type: "move"; ids: string[]; place: NotePlace }

export type NoteAuthor = { kind: "person" | "agent"; id: string; name?: string }
export type NoteOperationOptions = { operationId?: string; author?: NoteAuthor; newId?: () => string }
export type NoteOperationResult =
  | { status: "applied"; transaction: Transaction; blockIds: string[] }
  | { status: "duplicate" | "unchanged" }

export type NoteOperationMeta = { operationId?: string; operationIds?: string[]; author?: NoteAuthor }
export type NoteOperationLedgerState = { has(id: string): boolean; ids(): string[]; readonly size: number }

const OP_KEYS: Record<string, ReadonlySet<string>> = {
  insert: new Set(["type", "place", "blocks"]),
  replace: new Set(["type", "id", "blocks"]),
  update: new Set(["type", "id", "blockType", "props"]),
  replaceText: new Set(["type", "id", "cell", "from", "to", "expect", "text"]),
  remove: new Set(["type", "ids"]),
  move: new Set(["type", "ids", "place"]),
}

const graphemes = /* @__PURE__ */ new Intl.Segmenter(undefined, { granularity: "grapheme" })

function fail(code: NoteOperationErrorCode, message: string, index?: number, blockId?: string | null, cause?: unknown): never {
  throw new NoteOperationError(code, message, { index, blockId, cause })
}

export function isValidId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH
}

export function isValidOperationId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_OPERATION_ID_LENGTH
}

export function isGraphemeBoundary(text: string, offset: number): boolean {
  if (offset < 0 || offset > text.length) return false
  if (offset === 0 || offset === text.length) return true
  const prev = text.charCodeAt(offset - 1)
  const next = text.charCodeAt(offset)
  if (prev >= 0x20 && prev <= 0x7e && next >= 0x20 && next <= 0x7e) return true
  for (const seg of graphemes.segment(text)) {
    if (seg.index === offset) return true
    if (seg.index > offset) return false
  }
  return false
}

export function hasUnpairedSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
      if (n >= 0xdc00 && n <= 0xdfff) i++
      else return true
    } else if (c >= 0xdc00 && c <= 0xdfff) return true
  }
  return false
}

export function measureJsonChars(root: unknown, counters: { chars: number }, limit = MAX_OPERATION_CHARS): void {
  const stack: unknown[] = [root]
  while (stack.length > 0 && counters.chars <= limit) {
    const val = stack.pop()
    if (typeof val === "string") {
      counters.chars += val.length + 2
    } else if (val === null || val === undefined) {
      counters.chars += 4
    } else if (typeof val === "boolean") {
      counters.chars += val ? 4 : 5
    } else if (typeof val === "number") {
      counters.chars += Number.isFinite(val) ? String(val).length : 4
    } else if (Array.isArray(val)) {
      counters.chars += 2 + (val.length > 1 ? val.length - 1 : 0)
      for (let i = val.length - 1; i >= 0; i--) stack.push(val[i])
    } else if (typeof val === "object") {
      const keys = Object.keys(val as Record<string, unknown>)
      counters.chars += 2
      for (let i = keys.length - 1; i >= 0; i--) {
        const k = keys[i]
        const v = (val as Record<string, unknown>)[k]
        if (v === undefined) continue
        counters.chars += k.length + 4
        stack.push(v)
      }
    }
  }
}

function countBlocksAndValidateIds(blocks: readonly unknown[], counters: { blocks: number; chars: number }, index: number): void {
  const stack: (readonly unknown[])[] = [blocks]
  while (stack.length > 0) {
    const list = stack.pop()!
    for (let i = 0; i < list.length; i++) {
      const raw = list[i]
      if (++counters.blocks > MAX_INSERTED_BLOCKS) return
      if (!isPlainObject(raw)) continue
      if (raw.id !== undefined && !isValidId(raw.id)) {
        fail("invalid-operation", "Invalid block id: use 1..200 chars.", index)
      }
      if (Array.isArray(raw.children) && raw.children.length > 0) {
        stack.push(raw.children)
      }
    }
  }
  measureJsonChars(blocks, counters)
}

export function validatePlace(place: unknown, index: number): NotePlace {
  if (!isPlainObject(place)) fail("invalid-operation", "Invalid place: pass { before | after | inside | at }.", index)
  const keys = Object.keys(place)
  if (keys.length !== 1) fail("invalid-operation", "Invalid place: specify exactly one target key.", index)
  const k = keys[0]
  if (k === "at") {
    if (place.at !== "start" && place.at !== "end") fail("invalid-operation", "Invalid place.at: use 'start' or 'end'.", index)
    return place as NotePlace
  }
  if ((k === "before" || k === "after" || k === "inside") && isValidId(place[k])) return place as NotePlace
  fail("invalid-operation", `Invalid place.${k}: pass a valid block id.`, index)
}

export function validateAuthor(author: unknown): NoteAuthor {
  if (!isPlainObject(author)) fail("invalid-operation", "Invalid author: pass { kind, id, name? }.")
  for (const k in author) {
    if (k !== "kind" && k !== "id" && k !== "name") fail("invalid-operation", `Unknown author key '${k}'.`)
  }
  if ((author.kind !== "person" && author.kind !== "agent") || !isValidId(author.id) || (author.name !== undefined && (typeof author.name !== "string" || author.name.length > MAX_ID_LENGTH))) {
    fail("invalid-operation", "Invalid author: use kind 'person'|'agent' and non-empty id <= 200 chars.")
  }
  return author as NoteAuthor
}

export function validateOperationsStatic(
  operations: readonly NoteOperation[],
  counters: { blocks: number; chars: number } = { blocks: 0, chars: 0 },
): void {
  if (!Array.isArray(operations)) fail("invalid-operation", "Operations must be an array.")
  if (operations.length > MAX_OPERATIONS) fail("too-large", `Operation count exceeds limit (${MAX_OPERATIONS}). Split the batch.`)

  for (let i = 0; i < operations.length; i++) {
    const op = operations[i] as unknown
    if (!isPlainObject(op) || typeof op.type !== "string" || !Object.hasOwn(OP_KEYS, op.type)) {
      fail("invalid-operation", "Unknown or malformed operation.", i)
    }
    if (!hasOnlyKeys(op, OP_KEYS[op.type])) {
      fail("invalid-operation", `Operation '${op.type}' has an unknown key.`, i)
    }
    switch (op.type) {
      case "insert":
        validatePlace(op.place, i)
        if (!Array.isArray(op.blocks) || !op.blocks.length) fail("invalid-operation", "Insert needs non-empty blocks.", i)
        countBlocksAndValidateIds(op.blocks, counters, i)
        break
      case "replace":
        if (!isValidId(op.id)) fail("invalid-operation", "Invalid replace id.", i)
        if (!Array.isArray(op.blocks) || !op.blocks.length) fail("invalid-operation", "Replace needs non-empty blocks.", i, op.id)
        countBlocksAndValidateIds(op.blocks, counters, i)
        break
      case "update":
        if (!isValidId(op.id)) fail("invalid-operation", "Invalid update id.", i)
        if ((op.blockType !== undefined && (typeof op.blockType !== "string" || !op.blockType))
          || (op.props !== undefined && !isPlainObject(op.props))
          || (op.blockType === undefined && op.props === undefined)) {
          fail("invalid-operation", "Update requires blockType or props object.", i, op.id)
        }
        measureJsonChars(op, counters)
        break
      case "replaceText":
        if (!isValidId(op.id)) fail("invalid-operation", "Invalid replaceText id.", i)
        if (!Number.isInteger(op.from) || !Number.isInteger(op.to) || (op.from as number) < 0 || (op.to as number) < (op.from as number) || typeof op.expect !== "string" || typeof op.text !== "string") {
          fail("invalid-operation", "Invalid replaceText fields: pass integer 0 <= from <= to and string expect/text.", i, op.id)
        }
        if (op.cell !== undefined && !(Array.isArray(op.cell) && op.cell.length === 2 && op.cell.every(n => Number.isInteger(n) && n >= 0))) {
          fail("invalid-operation", "Invalid replaceText cell: pass [row, column], both from 0.", i, op.id)
        }
        counters.chars += op.text.length + op.expect.length
        break
      case "remove":
        if (!Array.isArray(op.ids) || !op.ids.length || !op.ids.every(isValidId)) fail("invalid-operation", "Remove requires a non-empty array of block ids.", i)
        measureJsonChars(op.ids, counters)
        break
      case "move":
        if (!Array.isArray(op.ids) || !op.ids.length || !op.ids.every(isValidId)) fail("invalid-operation", "Move requires a non-empty array of block ids.", i)
        validatePlace(op.place, i)
        measureJsonChars(op.ids, counters)
        break
    }
    if (counters.blocks > MAX_INSERTED_BLOCKS) fail("too-large", `Inserted block limit (${MAX_INSERTED_BLOCKS}) exceeded.`, i)
    if (counters.chars > MAX_OPERATION_CHARS) fail("too-large", `Character limit (${MAX_OPERATION_CHARS}) exceeded.`, i)
  }
}

export function assignIdsAndCollect(
  blocks: readonly NoteBlock[],
  assignTopLevel: (index: number) => string,
  assignNested: () => string,
  firstFallbackId?: string,
): { blocks: NoteBlock[]; allIds: string[]; topLevelIds: string[] } {
  const allIds: string[] = []
  const topLevelIds: string[] = []
  const walk = (list: readonly unknown[], isTop: boolean): NoteBlock[] =>
    list.map((raw, idx) => {
      if (!isPlainObject(raw)) {
        const assigned = isTop ? assignTopLevel(idx) : assignNested()
        allIds.push(assigned)
        if (isTop) topLevelIds.push(assigned)
        return {
          id: assigned,
          type: UNKNOWN_BLOCK_TYPE,
          props: { payload: JSON.stringify(raw === undefined ? null : raw) },
        } as NoteBlock
      }
      const id = typeof raw.id === "string" && raw.id.length > 0
        ? raw.id
        : isTop
          ? (idx === 0 && firstFallbackId ? firstFallbackId : assignTopLevel(idx))
          : assignNested()
      allIds.push(id)
      if (isTop) topLevelIds.push(id)
      const nextChildren = Array.isArray(raw.children) && raw.children.length > 0 ? walk(raw.children, false) : raw.children
      if (id === raw.id && nextChildren === raw.children) return raw as NoteBlock
      return { ...(raw as NoteBlock), id, ...(nextChildren !== undefined ? { children: nextChildren as NoteBlock[] } : {}) } as NoteBlock
    })
  return { blocks: walk(blocks, true), allIds, topLevelIds }
}

function assertUniqueNewIds(doc: ProseMirrorNode, newIds: readonly string[], index: number, excluded?: { from: number; to: number }): void {
  const seen = new Set<string>()
  for (const id of newIds) {
    if (seen.has(id)) fail("invalid-operation", `Duplicate block id '${id}'. Use unique ids.`, index, id)
    seen.add(id)
  }
  for (const m of locateBlocks(doc, newIds)) {
    if (excluded && m.pos >= excluded.from && m.pos < excluded.to) continue
    fail("invalid-operation", `Block id '${m.id}' already exists. Use a unique id.`, index, m.id)
  }
}

export function findOperationLedgerState(state: EditorState): NoteOperationLedgerState | null {
  const plugin = state.plugins.find(p => Boolean((p.spec as { noteOperationLedger?: boolean }).noteOperationLedger))
  const st = plugin?.getState(state) as NoteOperationLedgerState | undefined
  return st && typeof st.has === "function" ? st : null
}

export function hasOperationBlocks(doc: ProseMirrorNode, operationId: string): boolean {
  let found = false
  doc.descendants(node => {
    if (found) return false
    if (node.type.name === "blockContainer" || node.type.isInGroup("bnBlock")) {
      if (isOperationBlockId(node.attrs.id, operationId)) { found = true; return false }
      return node.childCount > 1
    }
    return node.type.name === "blockGroup" || node.type.name === "columnList" || node.type.name === "column"
  })
  return found
}

function makeLedgerState(entries: readonly string[], limit: number): NoteOperationLedgerState {
  const set = new Set<string>()
  for (let i = Math.max(0, entries.length - limit); i < entries.length; i++) {
    if (entries[i]) set.add(entries[i])
  }
  return { has: id => set.has(id), ids: () => Array.from(set), get size() { return set.size } }
}

/** The ids that the ledger of this state remembers, oldest first. Save them with the note, and pass them as `applied`. */
export function appliedNoteOperations(state: EditorState): string[] {
  return findOperationLedgerState(state)?.ids() ?? []
}

export function createNoteOperationLedger(options?: { limit?: number; applied?: readonly string[] }): Plugin {
  const limit = options?.limit && Number.isInteger(options.limit) && options.limit > 0 ? options.limit : DEFAULT_LEDGER_LIMIT
  const spec: PluginSpec<NoteOperationLedgerState> & { noteOperationLedger: true } = {
    noteOperationLedger: true,
    state: {
      init: () => makeLedgerState(options?.applied ?? [], limit),
      apply(tr, value) {
        const meta = tr.getMeta(OPERATION_META_KEY) as NoteOperationMeta | undefined
        if (!meta) return value
        const incoming = [...(meta.operationId ? [meta.operationId] : []), ...(meta.operationIds ?? [])].filter(id => id && !value.has(id))
        return incoming.length ? makeLedgerState([...value.ids(), ...incoming], limit) : value
      },
    },
  }
  return new Plugin(spec)
}

function insertNodesAtPlace(tr: Transaction, schema: Schema, nodes: ProseMirrorNode[], place: NotePlace, index: number, hint?: { id: string; posBefore: number }): void {
  const rootGroup = tr.doc.firstChild
  if (!rootGroup || rootGroup.type.name !== "blockGroup") fail("schema-rejected", "Document root lacks blockGroup.", index)
  if ("at" in place) {
    tr.insert(place.at === "start" ? 1 : 1 + rootGroup.content.size, nodes)
    return
  }
  const targetId = "before" in place ? place.before : "after" in place ? place.after : place.inside
  let targetPos = -1
  let targetNode: ProseMirrorNode | null = null
  if (hint && hint.id === targetId) {
    const mapped = tr.mapping.map(hint.posBefore, 1)
    const cand = mapped >= 0 && mapped <= tr.doc.content.size ? tr.doc.nodeAt(mapped) : null
    if (cand && (cand.type.name === "blockContainer" || cand.type.isInGroup("bnBlock")) && cand.attrs.id === targetId) {
      targetPos = mapped
      targetNode = cand
    }
  }
  if (!targetNode) {
    const found = locateBlocks(tr.doc, [targetId])
    if (!found.length) fail("block-missing", `Target block '${targetId}' not found.`, index, targetId)
    targetPos = found[0].pos
    targetNode = found[0].node
  }
  if ("before" in place) tr.insert(targetPos, nodes)
  else if ("after" in place) tr.insert(targetPos + targetNode.nodeSize, nodes)
  else if (targetNode.childCount > 1 && targetNode.lastChild?.type.name === "blockGroup") tr.insert(targetPos + targetNode.nodeSize - 2, nodes)
  else tr.insert(targetPos + targetNode.nodeSize - 1, schema.nodes.blockGroup.createChecked(null, nodes))
}

function buildInlineFragment(schema: Schema, body: ProseMirrorNode, text: string, marks: readonly Mark[]): Fragment {
  if (!text) return Fragment.empty
  const allowed = marks.filter(m => body.type.allowsMarkType(m.type))
  if (body.type.name === "codeBlock" || !text.includes("\n") || !schema.nodes.hardBreak || !body.type.contentMatch.matchType(schema.nodes.hardBreak)) {
    return Fragment.from(schema.text(text, allowed))
  }
  const parts = text.split("\n")
  const nodes: ProseMirrorNode[] = []
  for (let i = 0; i < parts.length; i++) {
    if (parts[i]) nodes.push(schema.text(parts[i], allowed))
    if (i < parts.length - 1) nodes.push(schema.nodes.hardBreak.create())
  }
  return Fragment.from(nodes)
}

function applyUpdate(tr: Transaction, schema: Schema, op: Extract<NoteOperation, { type: "update" }>, index: number): boolean {
  const target = locateBlocks(tr.doc, [op.id])[0]
  if (!target) fail("block-missing", `Block '${op.id}' not found.`, index, op.id)
  const body = target.node.firstChild
  if (!body) fail("schema-rejected", `Block '${op.id}' has no body.`, index, op.id)

  let targetType = body.type
  if (op.blockType !== undefined && op.blockType !== body.type.name) {
    const cand = schema.nodes[op.blockType]
    if (!cand || !cand.isInGroup("blockContent") || op.blockType === UNKNOWN_BLOCK_TYPE || body.type.name === UNKNOWN_BLOCK_TYPE || body.type.name === "table" || op.blockType === "table" || (body.content.size > 0 && cand.spec.content === "") || !cand.validContent(body.content)) {
      fail("schema-rejected", `Cannot change block '${op.id}' to '${op.blockType}' without dropping content.`, index, op.id)
    }
    targetType = cand
  }

  if (body.type.name === UNKNOWN_BLOCK_TYPE && op.props) {
    let parsed: Record<string, unknown> = {}
    try { const obj = JSON.parse(String(body.attrs.payload ?? "")); if (isPlainObject(obj)) parsed = obj } catch { /* fallback */ }
    const nextPayload = JSON.stringify({ ...parsed, props: { ...(isPlainObject(parsed.props) ? parsed.props : {}), ...op.props } })
    if (nextPayload === body.attrs.payload) return false
    tr.setNodeMarkup(target.pos + 1, undefined, { ...body.attrs, payload: nextPayload })
    return true
  }

  const attrSpec = (targetType.spec.attrs ?? {}) as Record<string, { default?: unknown }>
  const nextAttrs: Record<string, unknown> = {}
  for (const [k, def] of Object.entries(attrSpec)) nextAttrs[k] = k in body.attrs ? body.attrs[k] : def.default

  let preservedProps: Record<string, unknown> = {}
  let preservedKeys: Record<string, unknown> | undefined
  if (typeof body.attrs[PRESERVED_PROPS_KEY] === "string" && body.attrs[PRESERVED_PROPS_KEY]) {
    try {
      const p = JSON.parse(body.attrs[PRESERVED_PROPS_KEY] as string)
      if (isPlainObject(p)) {
        if (isPlainObject(p.props)) preservedProps = { ...p.props }
        if (isPlainObject(p.keys)) preservedKeys = p.keys
      }
    } catch { /* ignore */ }
  }

  const blockMeta = getSchemaMeta(getNoteBlockSchema()).blocks.get(targetType.name)
  let preservedTouched = false
  if (op.props) {
    for (const [k, v] of Object.entries(op.props)) {
      if (v === undefined || k === PRESERVED_PROPS_KEY) continue
      if (k in attrSpec) {
        const propMeta = blockMeta?.propSchema[k]
        const defVal = attrSpec[k]?.default
        const valid = propMeta
          ? isValidKnownPropValue(propMeta, v)
          : (v !== null && typeof v !== "object"
            && (defVal === undefined || (typeof defVal === "boolean" ? typeof v === "boolean" : typeof defVal === "number" ? typeof v === "number" && Number.isFinite(v) : typeof v === "string")))
        if (!valid) {
          fail("schema-rejected", `Invalid value for property '${k}' on block '${op.id}'.`, index, op.id)
        }
        nextAttrs[k] = v
        if (k in preservedProps) { delete preservedProps[k]; preservedTouched = true }
      } else {
        preservedProps[k] = v
        preservedTouched = true
      }
    }
  }

  if (preservedTouched && PRESERVED_PROPS_KEY in attrSpec) {
    const hasP = Object.keys(preservedProps).length > 0
    const hasK = Boolean(preservedKeys && Object.keys(preservedKeys).length > 0)
    nextAttrs[PRESERVED_PROPS_KEY] = hasP || hasK ? JSON.stringify({ ...(hasP ? { props: preservedProps } : {}), ...(hasK ? { keys: preservedKeys } : {}) }) : ""
  }

  const sameType = targetType === body.type
  if (sameType && Object.keys(nextAttrs).every(k => body.attrs[k] === nextAttrs[k])) return false
  try {
    tr.setNodeMarkup(target.pos + 1, sameType ? undefined : targetType, nextAttrs)
  } catch (cause) {
    fail("schema-rejected", `Schema rejected update on block '${op.id}'.`, index, op.id, cause)
  }
  return true
}

/** The body that holds the text of a block or of one table cell, and where its text starts after the start of the block. */
export function textPlace(block: ProseMirrorNode, cell?: readonly [number, number]): { body: ProseMirrorNode; start: number } | null {
  const body = block.firstChild
  if (!cell) return body?.isTextblock ? { body, start: 2 } : null
  const row = body?.type.name === "table" ? body.maybeChild(cell[0]) : null, text = row?.maybeChild(cell[1])?.firstChild
  if (!text?.isTextblock || row!.child(cell[1]).childCount !== 1) return null
  let start = 5
  for (let r = 0; r < cell[0]; r++) start += body!.child(r).nodeSize
  for (let c = 0; c < cell[1]; c++) start += row!.child(c).nodeSize
  return { body: text, start }
}

/**
 * New content must be readable for the person: a block or an inline item that shows only as a placeholder, or a known
 * property with a wrong value, is a mistake of the caller. Content that the note has already can be repeated.
 */
function refuseUnknown(nodes: readonly ProseMirrorNode[], doc: ProseMirrorNode, index: number): void {
  const { blocks } = getSchemaMeta(getNoteBlockSchema())
  const read = (json: unknown): unknown => { try { return JSON.parse(String(json)) } catch { return null } }
  const find = (root: ProseMirrorNode, found: Map<string, string>) => root.descendants(node => {
    const { payload, [PRESERVED_PROPS_KEY]: preserved } = node.attrs, item = payload ? read(payload) : null
    if (node.type.name === UNKNOWN_BLOCK_TYPE) {
      const type = isPlainObject(item) && typeof item.type === "string" ? item.type : ""
      found.set(`${payload}`, blocks.has(type) ? `The content of a '${type}' block has a wrong form.`
        : `${/^[\w-]{1,40}$/.test(type) ? `'${type}' is no block type` : "A block has no known type"}. Use one of: ${[...blocks.keys()].join(", ")}.`)
    } else if (node.type.name === UNKNOWN_INLINE_TYPE) {
      if (!(isPlainObject(item) && item.type === "text" && item.text === "")) found.set(`${payload}`, "An inline item has a wrong form. Use { type: \"text\", text, styles } or { type: \"link\", href, content }.")
    } else if (preserved) {
      const props = (read(preserved) as { props?: object } | null)?.props ?? {}, known = blocks.get(node.type.name)?.knownProps
      const wrong = Object.keys(props).find(key => known?.has(key))
      if (wrong) found.set(`${node.type.name}/${wrong}/${preserved}`, `The property '${wrong}' of a '${node.type.name}' block has a wrong value.`)
    }
  })
  const found = new Map<string, string>()
  for (const node of nodes) { find(node, found) }
  if (!found.size) return
  const present = new Map<string, string>()
  find(doc, present)
  for (const [key, message] of found) if (!present.has(key)) fail("schema-rejected", message, index)
}

function applyReplaceText(tr: Transaction, schema: Schema, op: Extract<NoteOperation, { type: "replaceText" }>, index: number): boolean {
  const target = locateBlocks(tr.doc, [op.id])[0]
  if (!target) fail("block-missing", `Block '${op.id}' not found.`, index, op.id)
  const place = textPlace(target.node, op.cell)
  if (!place) fail("schema-rejected", target.node.firstChild?.type.name === "table" ? `Block '${op.id}' is a table. Pass 'cell' with a row and a column that it has.` : `Block '${op.id}' is not editable text.`, index, op.id)
  const { body, start } = place

  const current = extractBlockBodyText(body)
  if (op.to > current.length) fail("text-changed", `Range exceeds length of block '${op.id}'. Re-read and retry.`, index, op.id)
  if (!isGraphemeBoundary(current, op.from) || !isGraphemeBoundary(current, op.to)) {
    fail("grapheme-split", `Offsets split a grapheme cluster in block '${op.id}'.`, index, op.id)
  }
  if (current.slice(op.from, op.to) !== op.expect) {
    fail("text-changed", `Text of block '${op.id}' changed. Re-read and retry.`, index, op.id)
  }
  if (op.expect === op.text) return false

  const docFrom = target.pos + start + op.from
  const docTo = target.pos + start + op.to
  const $start = tr.doc.resolve(docFrom)
  const primary = op.from < op.to ? $start.nodeAfter : $start.nodeBefore
  const fallback = op.from < op.to ? $start.nodeBefore : $start.nodeAfter
  const marks: readonly Mark[] = primary?.isText ? primary.marks : fallback?.isText ? fallback.marks : []

  if (!op.text) tr.delete(docFrom, docTo)
  else tr.replaceWith(docFrom, docTo, buildInlineFragment(schema, body, op.text, marks))
  return true
}

function locateAllOrFail(doc: ProseMirrorNode, ids: readonly string[], index: number) {
  const uniqueIds = Array.from(new Set(ids))
  const foundIds = new Set<string>()
  const matches = locateBlocks(doc, uniqueIds, { topMost: true, foundIds })
  if (foundIds.size !== uniqueIds.length) {
    const missing = uniqueIds.find(id => !foundIds.has(id)) ?? uniqueIds[0]
    fail("block-missing", `Block '${missing}' not found.`, index, missing)
  }
  return matches
}

export function applyNoteOperations(
  state: EditorState,
  operations: readonly NoteOperation[],
  options?: NoteOperationOptions,
): NoteOperationResult {
  if (options?.operationId !== undefined && !isValidOperationId(options.operationId)) {
    fail("invalid-operation", `Invalid operationId: must be a non-empty string of at most ${MAX_OPERATION_ID_LENGTH} characters.`)
  }
  if (options?.author !== undefined) validateAuthor(options.author)
  validateOperationsStatic(operations)
  if (!operations.length) return { status: "unchanged" }

  const operationId = options?.operationId
  if (operationId && (findOperationLedgerState(state)?.has(operationId) || hasOperationBlocks(state.doc, operationId))) {
    return { status: "duplicate" }
  }

  const fallbackNewId = options?.newId ?? defaultBlockId
  let topBase = 0
  let nestedSeq = 0
  const assignNested = () => (operationId ? `${operationId}/n${nestedSeq++}` : fallbackNewId())
  const { schema } = state
  const blockSchema = getNoteBlockSchema()
  // The time 0 also closes the undo step at its end, so that a letter typed right after it is a step of its own.
  const tr = closeHistory(state.tr).setTime(0)
  const touched: string[] = []
  const touchedSet = new Set<string>()
  const addTouched = (id: string) => { if (!touchedSet.has(id)) { touchedSet.add(id); touched.push(id) } }

  const toNodes = (blocks: NoteBlock[], index: number) => {
    const report = { unknownBlockIds: [], unknownInline: 0, preservedPropBlockIds: [] }
    const nodes = blocks.map(block => {
      try { return blockToNodeLossless(block, schema, report, assignNested, blockSchema) }
      catch (cause) { fail("schema-rejected", "Schema rejected block.", index, typeof block.id === "string" ? block.id : null, cause) }
    })
    if (report.unknownBlockIds.length || report.unknownInline || report.preservedPropBlockIds.length) refuseUnknown(nodes, tr.doc, index)
    return nodes
  }

  for (let i = 0; i < operations.length; i++) {
    const op = operations[i]
    if (op.type === "insert") {
      const base = topBase
      topBase += op.blocks.length
      const prep = assignIdsAndCollect(op.blocks, idx => (operationId ? `${operationId}/${base + idx}` : fallbackNewId()), assignNested)
      assertUniqueNewIds(tr.doc, prep.allIds, i)
      insertNodesAtPlace(tr, schema, toNodes(prep.blocks, i), op.place, i)
      prep.topLevelIds.forEach(addTouched)
    } else if (op.type === "replace") {
      const target = locateBlocks(tr.doc, [op.id])[0]
      if (!target) fail("block-missing", `Block '${op.id}' not found.`, i, op.id)
      const base = topBase
      topBase += op.blocks.length
      const prep = assignIdsAndCollect(op.blocks, idx => (operationId ? `${operationId}/${base + idx}` : fallbackNewId()), assignNested, op.id)
      assertUniqueNewIds(tr.doc, prep.allIds, i, { from: target.pos, to: target.pos + target.node.nodeSize })
      tr.replaceWith(target.pos, target.pos + target.node.nodeSize, toNodes(prep.blocks, i))
      prep.topLevelIds.forEach(addTouched)
    } else if (op.type === "update") {
      if (applyUpdate(tr, schema, op, i)) addTouched(op.id)
    } else if (op.type === "replaceText") {
      if (applyReplaceText(tr, schema, op, i)) addTouched(op.id)
    } else if (op.type === "remove") {
      const matches = locateAllOrFail(tr.doc, op.ids, i)
      const rootGroup = tr.doc.firstChild
      if (!rootGroup || rootGroup.type.name !== "blockGroup") fail("schema-rejected", "Document root lacks blockGroup.", i)
      const topCount = matches.filter(m => m.parent === rootGroup).length
      if (rootGroup.childCount > 0 && topCount === rootGroup.childCount) {
        const fbId = operationId ? `${operationId}/${topBase++}` : fallbackNewId()
        tr.replaceWith(1, 1 + rootGroup.content.size, schema.nodes.blockContainer.createChecked({ id: fbId }, schema.nodes.paragraph.createChecked()))
      } else {
        applyBlockDeletions(tr, matches)
      }
    } else {
      const matches = locateAllOrFail(tr.doc, op.ids, i)
      let hint: { id: string; posBefore: number } | undefined
      if (!("at" in op.place)) {
        const anchorId = "before" in op.place ? op.place.before : "after" in op.place ? op.place.after : op.place.inside
        const anchor = locateBlocks(tr.doc, [anchorId])[0]
        if (!anchor) fail("block-missing", `Move target '${anchorId}' not found.`, i, anchorId)
        for (const m of matches) {
          if (anchor.pos >= m.pos && anchor.pos < m.pos + m.node.nodeSize) {
            fail("invalid-operation", `Cannot move block '${m.id}' into itself.`, i, m.id)
          }
        }
        hint = { id: anchor.id, posBefore: anchor.pos }
      } else {
        const rootGroup = tr.doc.firstChild
        if (rootGroup && matches.length === rootGroup.childCount && matches.every(m => m.parent === rootGroup)) continue
      }
      const movedNodes = matches.map(m => m.node)
      applyBlockDeletions(tr, matches)
      insertNodesAtPlace(tr, schema, movedNodes, op.place, i, hint)
      matches.forEach(m => addTouched(m.id))
    }
  }

  if (!tr.docChanged) return { status: "unchanged" }
  try { checkChangedRanges(tr) }
  catch (cause) { fail("schema-rejected", "Resulting document failed schema validation.", -1, null, cause) }

  if (operationId || options?.author) {
    tr.setMeta(OPERATION_META_KEY, {
      ...(operationId ? { operationId } : {}),
      ...(options?.author ? { author: options.author } : {}),
    } satisfies NoteOperationMeta)
  }
  return { status: "applied", transaction: tr, blockIds: touched }
}
