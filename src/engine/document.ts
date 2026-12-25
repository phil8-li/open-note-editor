import { blockToNode, nodeToBlock } from "@blocknote/core"
import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model"
import { defaultBlockId, getNoteBlockSchema } from "../block-actions.ts"
import { hasOnlyKeys, isPlainObject, NoteDocumentError } from "./errors.ts"
import {
  PRESERVED_PROPS_KEY,
  PRESERVED_STYLES_KEY,
  UNKNOWN_BLOCK_TYPE,
  UNKNOWN_INLINE_TYPE,
} from "./placeholders.ts"
import { noteSchema } from "./schema.ts"

export const NOTE_FORMAT = "open-note-editor/note" as const
export const NOTE_SCHEMA_VERSION = 1 as const

export type NoteBlock = {
  id?: string
  type: string
  props?: Record<string, unknown>
  content?: unknown
  children?: NoteBlock[]
  [extra: string]: unknown
}

export type NoteFile = {
  format: typeof NOTE_FORMAT
  schemaVersion: number
  blocks: NoteBlock[]
  appliedOperations?: string[]
  operationLedger?: unknown
  [extra: string]: unknown
}

export type NoteMigration = {
  from: number
  up(blocks: NoteBlock[]): NoteBlock[]
  down(blocks: NoteBlock[]): NoteBlock[]
}

export type NoteOpenReport = {
  schemaVersion: number
  migrated: [number, number] | null
  newerThanReader: boolean
  unknownBlockIds: string[]
  unknownInline: number
  preservedPropBlockIds: string[]
}

type PropSpecMeta = { default?: unknown; type?: string; values?: readonly unknown[] }

type BlockSpecMeta = {
  content: "inline" | "none" | "table" | "plain"
  knownProps: Set<string>
  propSchema: Record<string, PropSpecMeta>
}

type SchemaMeta = {
  blocks: Map<string, BlockSpecMeta>
  styles: Map<string, "boolean" | "string">
}

export type EncodeReport = {
  unknownBlockIds: string[]
  unknownInline: number
  preservedPropBlockIds: string[]
}

const STANDARD_BLOCK_KEYS = new Set(["id", "type", "props", "content", "children"])
const TEXT_INLINE_KEYS = new Set(["type", "text", "styles"])
const LINK_INLINE_KEYS = new Set(["type", "href", "content"])
const TABLE_CONTENT_KEYS = new Set(["type", "columnWidths", "headerRows", "headerCols", "rows"])
const TABLE_CELL_KEYS = new Set(["type", "content", "props"])
const TABLE_CELL_PROP_KEYS = new Set(["colspan", "rowspan", "backgroundColor", "textColor", "textAlignment"])

const schemaMetaCache = new WeakMap<object, SchemaMeta>()
const decodedBlockCache = new WeakMap<ProseMirrorNode, NoteBlock>()

export function getSchemaMeta(blockSchema: ReturnType<typeof getNoteBlockSchema>): SchemaMeta {
  const cached = schemaMetaCache.get(blockSchema as object)
  if (cached) return cached

  const blocks = new Map<string, BlockSpecMeta>()
  const rawBlockSpecs = (blockSchema as unknown as { blockSpecs?: Record<string, any> }).blockSpecs ?? {} // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const [type, spec] of Object.entries(rawBlockSpecs)) {
    if (type === UNKNOWN_BLOCK_TYPE) continue
    const config = spec?.config ?? spec
    const propSchema = (config?.propSchema ?? {}) as BlockSpecMeta["propSchema"]
    const knownProps = new Set(Object.keys(propSchema).filter(k => k !== PRESERVED_PROPS_KEY))
    blocks.set(type, { content: (config?.content ?? "inline") as BlockSpecMeta["content"], knownProps, propSchema })
  }

  const styles = new Map<string, "boolean" | "string">()
  const rawStyleSpecs = (blockSchema as unknown as { styleSpecs?: Record<string, any> }).styleSpecs ?? {} // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const [name, spec] of Object.entries(rawStyleSpecs)) {
    if (name === PRESERVED_STYLES_KEY) continue
    styles.set(name, (spec?.config?.propSchema ?? spec?.propSchema) === "string" ? "string" : "boolean")
  }

  const meta: SchemaMeta = { blocks, styles }
  schemaMetaCache.set(blockSchema as object, meta)
  return meta
}

function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string" || !raw) return undefined
  try { return JSON.parse(raw) } catch { return undefined }
}

function mapChanged<T>(list: readonly T[], fn: (item: T) => T): T[] | null {
  let changed = false
  const out = new Array<T>(list.length)
  for (let i = 0; i < list.length; i++) {
    const next = fn(list[i])
    if (next !== list[i]) changed = true
    out[i] = next
  }
  return changed ? out : null
}

function restoreInlineItem(item: unknown): unknown {
  if (!isPlainObject(item)) return item
  if (item.type === UNKNOWN_INLINE_TYPE && isPlainObject(item.props) && typeof item.props.payload === "string") {
    const parsed = parseJson(item.props.payload)
    return parsed !== undefined ? parsed : item
  }
  if (item.type === "text" && isPlainObject(item.styles) && PRESERVED_STYLES_KEY in item.styles) {
    const nextStyles: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(item.styles)) {
      if (k !== PRESERVED_STYLES_KEY) nextStyles[k] = v
    }
    const parsed = parseJson(item.styles[PRESERVED_STYLES_KEY])
    if (isPlainObject(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (!(k in nextStyles)) nextStyles[k] = v
      }
    }
    return { ...item, styles: nextStyles }
  }
  if (item.type === "link" && Array.isArray(item.content)) {
    const next = mapChanged(item.content, restoreInlineItem)
    return next ? { ...item, content: next } : item
  }
  return item
}

function restoreTableContent(content: Record<string, unknown>): Record<string, unknown> {
  if (content.type !== "tableContent" || !Array.isArray(content.rows)) return content
  const nextRows = mapChanged(content.rows, row => {
    if (!isPlainObject(row) || !Array.isArray(row.cells)) return row
    const nextCells = mapChanged(row.cells, cell => {
      if (Array.isArray(cell)) return mapChanged(cell, restoreInlineItem) ?? cell
      if (isPlainObject(cell) && Array.isArray(cell.content)) {
        const next = mapChanged(cell.content, restoreInlineItem)
        return next ? { ...cell, content: next } : cell
      }
      return cell
    })
    return nextCells ? { ...row, cells: nextCells } : row
  })
  return nextRows ? { ...content, rows: nextRows } : content
}

export function decodeNoteBlock(raw: unknown): NoteBlock {
  if (!isPlainObject(raw)) return raw as NoteBlock

  if (raw.type === UNKNOWN_BLOCK_TYPE) {
    const parsed = parseJson(isPlainObject(raw.props) ? raw.props.payload : "")
    if (parsed === undefined) return { id: typeof raw.id === "string" ? raw.id : undefined, type: "unknown", children: [] }
    if (!isPlainObject(parsed)) return parsed as NoteBlock
    const decoded: Record<string, unknown> = "id" in parsed
      ? { ...parsed }
      : (typeof raw.id === "string" && raw.id ? { id: raw.id, ...parsed } : { ...parsed })
    const liveChildren = Array.isArray(raw.children) ? raw.children.map(decodeNoteBlock) : []
    if (liveChildren.length > 0 || !("children" in parsed)) {
      decoded.children = liveChildren
    }
    return decoded as NoteBlock
  }

  let nextProps = raw.props as Record<string, unknown> | undefined
  let extraKeys: Record<string, unknown> | null = null
  let emptyMeta: Record<string, unknown> | null = null
  const spec = typeof raw.type === "string" ? getSchemaMeta(getNoteBlockSchema()).blocks.get(raw.type) : undefined
  if (isPlainObject(raw.props) && PRESERVED_PROPS_KEY in raw.props) {
    nextProps = {}
    for (const [k, v] of Object.entries(raw.props)) {
      if (k !== PRESERVED_PROPS_KEY) nextProps[k] = v
    }
    const parsed = parseJson(raw.props[PRESERVED_PROPS_KEY])
    if (isPlainObject(parsed)) {
      if (isPlainObject(parsed.props)) {
        for (const [k, v] of Object.entries(parsed.props)) {
          if (spec && spec.knownProps.has(k)) {
            const def = spec.propSchema[k]?.default
            const unchanged = nextProps[k] === def && (k !== "textAlignment" || nextProps.textAlignOverride !== true)
            if (unchanged) nextProps[k] = v
          } else {
            nextProps[k] = v
          }
        }
      }
      if (isPlainObject(parsed.keys)) extraKeys = parsed.keys
      if (isPlainObject(parsed.empty)) emptyMeta = parsed.empty
    }
  }

  let nextContent = raw.content
  if (Array.isArray(raw.content)) {
    nextContent = mapChanged(raw.content, restoreInlineItem) ?? raw.content
  } else if (isPlainObject(raw.content) && raw.content.type === "tableContent") {
    nextContent = restoreTableContent(raw.content)
  }

  let nextChildren: unknown = Array.isArray(raw.children) && raw.children.length > 0
    ? (mapChanged(raw.children, decodeNoteBlock) ?? raw.children)
    : raw.children

  let restoredProps: unknown = nextProps
  if (emptyMeta) {
    if ("props" in emptyMeta && nextProps && spec) {
      const allDefault = Object.entries(nextProps).every(([k, v]) => spec.knownProps.has(k) && v === spec.propSchema[k]?.default)
      if (allDefault) restoredProps = emptyMeta.props
    }
    if ("content" in emptyMeta) {
      const isEmptyLive = spec?.content === "none"
        || nextContent === undefined
        || nextContent === ""
        || (Array.isArray(nextContent) && nextContent.length === 0)
      if (isEmptyLive) nextContent = emptyMeta.content
    }
    if ("children" in emptyMeta && (!Array.isArray(nextChildren) || nextChildren.length === 0)) {
      nextChildren = emptyMeta.children
    }
  }

  if (restoredProps === raw.props && !extraKeys && nextContent === raw.content && nextChildren === raw.children) {
    return raw as NoteBlock
  }
  const out: Record<string, unknown> = { ...raw }
  if (restoredProps !== raw.props) out.props = restoredProps
  if (nextContent !== raw.content) out.content = nextContent
  if (nextChildren !== raw.children) out.children = nextChildren
  if (extraKeys) Object.assign(out, extraKeys)
  return out as NoteBlock
}

export function isValidKnownPropValue(spec: PropSpecMeta | undefined, value: unknown): boolean {
  if (!spec || value === null || typeof value === "object") return false
  if (Array.isArray(spec.values)) return spec.values.includes(value)
  if (spec.type === "boolean" || typeof spec.default === "boolean") return typeof value === "boolean"
  if (spec.type === "number" || typeof spec.default === "number") return typeof value === "number" && Number.isFinite(value)
  if (typeof spec.default === "string") return typeof value === "string"
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
}

function wrapUnknownInline(item: unknown, report: EncodeReport): unknown {
  report.unknownInline++
  return { type: UNKNOWN_INLINE_TYPE, props: { payload: JSON.stringify(item) } }
}

function isKnownStyleValid(meta: SchemaMeta, key: string, val: unknown): boolean {
  const kind = meta.styles.get(key)
  return Boolean(kind && (kind === "boolean" ? val === true : typeof val === "string" && val.length > 0))
}

function encodeTextItem(item: Record<string, unknown>, meta: SchemaMeta, report: EncodeReport): unknown {
  const styles = item.styles
  if (!hasOnlyKeys(item, TEXT_INLINE_KEYS) || typeof item.text !== "string" || (styles !== undefined && !isPlainObject(styles))) {
    return wrapUnknownInline(item, report)
  }
  if (item.text.length === 0) {
    return styles && Object.keys(styles).length > 0 ? wrapUnknownInline(item, report) : item
  }
  if (!styles) return item

  const hasCode = styles.code === true
  let hasExtra = false
  for (const k of Object.keys(styles)) {
    if (styles[k] === undefined) continue
    if ((hasCode && k !== "code") || !isKnownStyleValid(meta, k, styles[k])) {
      hasExtra = true
      break
    }
  }
  if (!hasExtra) return item

  const knownStyles: Record<string, unknown> = {}
  const extraStyles: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(styles)) {
    if (v === undefined) continue
    if ((!hasCode || k === "code") && isKnownStyleValid(meta, k, v)) knownStyles[k] = v
    else extraStyles[k] = v
  }
  if (Object.keys(extraStyles).length > 0) knownStyles[PRESERVED_STYLES_KEY] = JSON.stringify(extraStyles)
  return { type: "text", text: item.text, styles: knownStyles }
}

function encodeLinkItem(item: Record<string, unknown>, meta: SchemaMeta, report: EncodeReport): unknown {
  const content = item.content
  if (!hasOnlyKeys(item, LINK_INLINE_KEYS) || typeof item.href !== "string") return wrapUnknownInline(item, report)
  if (typeof content === "string") return content.length > 0 ? item : wrapUnknownInline(item, report)
  if (!Array.isArray(content) || content.length === 0) return wrapUnknownInline(item, report)

  let changed = false
  let totalText = 0
  const nextContent = new Array<unknown>(content.length)
  for (let i = 0; i < content.length; i++) {
    const child = content[i]
    if (typeof child === "string") {
      totalText += child.length
      nextContent[i] = child
      continue
    }
    if (!isPlainObject(child) || child.type !== "text" || !hasOnlyKeys(child, TEXT_INLINE_KEYS) || typeof child.text !== "string" || !child.text.length || (child.styles !== undefined && !isPlainObject(child.styles))) {
      return wrapUnknownInline(item, report)
    }
    // Inline code excludes the link mark in ProseMirror; keep the link lossless via unknownInline.
    if (isPlainObject(child.styles) && child.styles.code === true) {
      return wrapUnknownInline(item, report)
    }
    totalText += child.text.length
    const encoded = encodeTextItem(child, meta, report)
    if (encoded !== child) changed = true
    nextContent[i] = encoded
  }
  return totalText === 0 ? wrapUnknownInline(item, report) : changed ? { type: "link", href: item.href, content: nextContent } : item
}

function encodeInlineArray(items: readonly unknown[], meta: SchemaMeta, report: EncodeReport): unknown[] {
  return mapChanged(items, item => {
    if (typeof item === "string") return item
    if (!isPlainObject(item)) return wrapUnknownInline(item, report)
    if (item.type === "text") return encodeTextItem(item, meta, report)
    if (item.type === "link") return encodeLinkItem(item, meta, report)
    return wrapUnknownInline(item, report)
  }) ?? (items as unknown[])
}

function encodeTableContent(content: unknown, meta: SchemaMeta, report: EncodeReport): Record<string, unknown> | null {
  if (!isPlainObject(content) || content.type !== "tableContent" || !hasOnlyKeys(content, TABLE_CONTENT_KEYS) || !Array.isArray(content.rows) || !content.rows.length) return null
  if (content.columnWidths !== undefined && (!Array.isArray(content.columnWidths) || content.columnWidths.some(w => w !== null && w !== undefined && (typeof w !== "number" || !Number.isFinite(w))))) return null
  if (content.headerRows !== undefined && (!Number.isInteger(content.headerRows) || (content.headerRows as number) < 0 || (content.headerRows as number) > content.rows.length)) return null
  if (content.headerCols !== undefined && (!Number.isInteger(content.headerCols) || (content.headerCols as number) < 0)) return null

  let rowsChanged = false
  const nextRows = new Array<unknown>(content.rows.length)
  for (let r = 0; r < content.rows.length; r++) {
    const row = content.rows[r]
    if (!isPlainObject(row) || !Array.isArray(row.cells) || !row.cells.length || Object.keys(row).length !== 1) return null
    let cellsChanged = false
    const nextCells = new Array<unknown>(row.cells.length)
    for (let c = 0; c < row.cells.length; c++) {
      const cell = row.cells[c]
      if (typeof cell === "string") {
        nextCells[c] = cell
      } else if (Array.isArray(cell)) {
        const enc = encodeInlineArray(cell, meta, report)
        if (enc !== cell) cellsChanged = true
        nextCells[c] = enc
      } else if (isPlainObject(cell) && cell.type === "tableCell" && hasOnlyKeys(cell, TABLE_CELL_KEYS)) {
        if (cell.props !== undefined) {
          if (!isPlainObject(cell.props) || !hasOnlyKeys(cell.props, TABLE_CELL_PROP_KEYS)) return null
          for (const [pk, pv] of Object.entries(cell.props)) {
            if (pv === undefined) continue
            if (pk === "colspan" || pk === "rowspan" ? !Number.isInteger(pv) || (pv as number) < 1 : typeof pv !== "string") return null
          }
        }
        if (cell.content === undefined || typeof cell.content === "string") {
          nextCells[c] = cell
        } else if (Array.isArray(cell.content)) {
          const enc = encodeInlineArray(cell.content, meta, report)
          if (enc !== cell.content) {
            cellsChanged = true
            nextCells[c] = { ...cell, content: enc }
          } else nextCells[c] = cell
        } else return null
      } else return null
    }
    if (cellsChanged) rowsChanged = true
    nextRows[r] = cellsChanged ? { cells: nextCells } : row
  }
  return rowsChanged ? { ...content, rows: nextRows } : content
}

function isPlainCodeContent(content: unknown): boolean {
  if (content === undefined || typeof content === "string") return true
  if (!Array.isArray(content)) return false
  return content.every(item =>
    typeof item === "string"
    || (isPlainObject(item) && item.type === "text" && typeof item.text === "string" && hasOnlyKeys(item, TEXT_INLINE_KEYS)
      && (item.styles === undefined || (isPlainObject(item.styles) && Object.keys(item.styles).length === 0))),
  )
}

function wrapAsUnknownBlock(
  restored: unknown,
  meta: SchemaMeta,
  report: EncodeReport,
  newId: () => string,
  includeChildren = true,
): NoteBlock {
  if (!isPlainObject(restored)) {
    const id = newId()
    report.unknownBlockIds.push(id)
    return { id, type: UNKNOWN_BLOCK_TYPE, props: { payload: JSON.stringify(restored === undefined ? null : restored) } }
  }
  const hasValidId = typeof restored.id === "string" && restored.id.length > 0
  const id = hasValidId ? (restored.id as string) : newId()
  const hasArrayChildren = Array.isArray(restored.children)
  const payloadObj: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(restored)) {
    if (key === "id" && (hasValidId || value === undefined)) continue
    if (key === "children" && (hasArrayChildren || value === undefined)) continue
    payloadObj[key] = value
  }
  const children = includeChildren && hasArrayChildren && (restored.children as unknown[]).length > 0
    ? encodeBlockList(restored.children as readonly unknown[], meta, report, newId)
    : undefined
  report.unknownBlockIds.push(id)
  return {
    id,
    type: UNKNOWN_BLOCK_TYPE,
    props: { payload: JSON.stringify(payloadObj) },
    ...(children ? { children } : {}),
  }
}

function encodeOneBlock(
  input: unknown,
  meta: SchemaMeta,
  report: EncodeReport,
  newId: () => string,
  includeChildren = true,
): NoteBlock {
  const restored = decodeNoteBlock(input)
  const spec = isPlainObject(restored) && typeof restored.type === "string" ? meta.blocks.get(restored.type) : undefined
  const propsIsNull = isPlainObject(restored) && restored.props === null
  const childrenIsNull = isPlainObject(restored) && restored.children === null
  if (
    !isPlainObject(restored)
    || !spec
    || (restored.props !== undefined && !propsIsNull && !isPlainObject(restored.props))
    || (restored.children !== undefined && !childrenIsNull && !Array.isArray(restored.children))
  ) {
    return wrapAsUnknownBlock(restored, meta, report, newId, includeChildren)
  }

  let nextContent = restored.content
  const emptyMeta: Record<string, unknown> = {}
  let hasEmptyMeta = false
  if (propsIsNull) { emptyMeta.props = null; hasEmptyMeta = true }
  if (childrenIsNull) { emptyMeta.children = null; hasEmptyMeta = true }

  const inlineBefore = report.unknownInline
  if (spec.content === "none") {
    if (restored.content === null || restored.content === "" || (Array.isArray(restored.content) && restored.content.length === 0)) {
      emptyMeta.content = restored.content
      hasEmptyMeta = true
      nextContent = undefined
    } else if (restored.content !== undefined) {
      return wrapAsUnknownBlock(restored, meta, report, newId, includeChildren)
    }
  } else if (spec.content === "plain") {
    if (restored.content === null) {
      emptyMeta.content = null
      hasEmptyMeta = true
      nextContent = undefined
    } else if (!isPlainCodeContent(restored.content)) {
      return wrapAsUnknownBlock(restored, meta, report, newId, includeChildren)
    }
  } else if (spec.content === "inline") {
    if (restored.content === null) {
      emptyMeta.content = null
      hasEmptyMeta = true
      nextContent = undefined
    } else if (restored.content !== undefined && typeof restored.content !== "string") {
      if (!Array.isArray(restored.content)) return wrapAsUnknownBlock(restored, meta, report, newId, includeChildren)
      nextContent = encodeInlineArray(restored.content, meta, report)
    }
  } else if (spec.content === "table") {
    const enc = encodeTableContent(restored.content, meta, report)
    if (!enc) {
      report.unknownInline = inlineBefore
      return wrapAsUnknownBlock(restored, meta, report, newId, includeChildren)
    }
    nextContent = enc
  }

  let hasExtraKeys = false
  for (const key of Object.keys(restored)) {
    if (!STANDARD_BLOCK_KEYS.has(key) && restored[key] !== undefined) { hasExtraKeys = true; break }
  }
  let hasExtraProps = false
  const rawProps = propsIsNull ? undefined : (restored.props as Record<string, unknown> | undefined)
  if (rawProps) {
    for (const key of Object.keys(rawProps)) {
      if (rawProps[key] !== undefined && (!spec.knownProps.has(key) || !isValidKnownPropValue(spec.propSchema[key], rawProps[key]))) {
        hasExtraProps = true
        break
      }
    }
  }

  const nextChildren = includeChildren
    ? (Array.isArray(restored.children) && restored.children.length > 0
      ? encodeBlockList(restored.children, meta, report, newId)
      : (childrenIsNull ? undefined : (restored.children as NoteBlock[] | undefined)))
    : undefined

  const hasId = typeof restored.id === "string" && restored.id.length > 0
  const hasPreservedId = !hasId && "id" in restored && restored.id !== undefined
  if (hasPreservedId) hasExtraKeys = true

  if (
    hasId
    && !hasExtraKeys
    && !hasExtraProps
    && !hasEmptyMeta
    && nextContent === restored.content
    && (includeChildren ? nextChildren === restored.children : restored.children === undefined)
    && restored === input
  ) {
    return input as NoteBlock
  }

  const id = hasId ? (restored.id as string) : newId()
  const knownProps: Record<string, unknown> = {}
  const extraProps: Record<string, unknown> = {}
  if (rawProps) {
    for (const [k, v] of Object.entries(rawProps)) {
      if (v === undefined) continue
      if (spec.knownProps.has(k) && isValidKnownPropValue(spec.propSchema[k], v)) knownProps[k] = v
      else extraProps[k] = v
    }
  }
  const extraKeys: Record<string, unknown> = {}
  if (hasExtraKeys) {
    for (const [k, v] of Object.entries(restored)) {
      if (!STANDARD_BLOCK_KEYS.has(k) && v !== undefined) extraKeys[k] = v
    }
    if (hasPreservedId) extraKeys.id = restored.id
  }
  if (hasExtraProps || hasExtraKeys || hasEmptyMeta) {
    report.preservedPropBlockIds.push(id)
    knownProps[PRESERVED_PROPS_KEY] = JSON.stringify({
      ...(hasExtraProps ? { props: extraProps } : {}),
      ...(hasExtraKeys ? { keys: extraKeys } : {}),
      ...(hasEmptyMeta ? { empty: emptyMeta } : {}),
    })
  }

  return {
    id,
    type: restored.type as string,
    ...(rawProps || hasExtraProps || hasExtraKeys || hasEmptyMeta ? { props: knownProps } : {}),
    ...(nextContent !== undefined ? { content: nextContent } : {}),
    ...(nextChildren !== undefined ? { children: nextChildren } : {}),
  }
}

function encodeBlockList(blocks: readonly unknown[], meta: SchemaMeta, report: EncodeReport, newId: () => string): NoteBlock[] {
  return mapChanged(blocks as NoteBlock[], b => encodeOneBlock(b, meta, report, newId)) ?? (blocks as NoteBlock[])
}

export function encodeNoteBlocks(
  blocks: readonly unknown[],
  blockSchema: ReturnType<typeof getNoteBlockSchema> = getNoteBlockSchema(),
  newId: () => string = defaultBlockId,
): { blocks: NoteBlock[]; report: EncodeReport } {
  const report: EncodeReport = { unknownBlockIds: [], unknownInline: 0, preservedPropBlockIds: [] }
  return { blocks: encodeBlockList(blocks, getSchemaMeta(blockSchema), report, newId), report }
}

export function blockToNodeLossless(
  rawInput: unknown,
  schema: Schema,
  report?: EncodeReport,
  newId: () => string = defaultBlockId,
  blockSchema: ReturnType<typeof getNoteBlockSchema> = getNoteBlockSchema(),
): ProseMirrorNode {
  const meta = getSchemaMeta(blockSchema)
  const localReport: EncodeReport = report ?? { unknownBlockIds: [], unknownInline: 0, preservedPropBlockIds: [] }

  // Build children bottom-up first so any schema failure falls back only on the failing block, never its parent.
  let rawChildren: readonly unknown[] | null = null
  let shallowInput: unknown = rawInput
  if (isPlainObject(rawInput) && Array.isArray(rawInput.children) && rawInput.children.length > 0) {
    rawChildren = rawInput.children
    shallowInput = { ...rawInput, children: undefined }
  }

  const encoded = encodeOneBlock(shallowInput, meta, localReport, newId, false)
  let container: ProseMirrorNode
  try {
    const node = blockToNode(encoded as any, schema) // eslint-disable-line @typescript-eslint/no-explicit-any
    node.check()
    container = node
  } catch {
    if (!schema.nodes[UNKNOWN_BLOCK_TYPE]) {
      throw new NoteDocumentError("invalid-note", "Schema rejected block and lacks unknownBlock placeholder. Use getNoteBlockSchema().")
    }
    const fallback = wrapAsUnknownBlock(decodeNoteBlock(shallowInput), meta, localReport, newId, false)
    const idx = fallback.id ? localReport.preservedPropBlockIds.indexOf(fallback.id) : -1
    if (idx >= 0) localReport.preservedPropBlockIds.splice(idx, 1)
    container = blockToNode(fallback as any, schema) // eslint-disable-line @typescript-eslint/no-explicit-any
    container.check()
  }

  if (rawChildren) {
    const childNodes = rawChildren.map(child => blockToNodeLossless(child, schema, localReport, newId, blockSchema))
    const childGroup = schema.nodes.blockGroup.createChecked(null, childNodes)
    return container.copy(container.content.append(Fragment.from(childGroup)))
  }
  return container
}

export function migrateNote(file: NoteFile, to: number, migrations: readonly NoteMigration[]): NoteFile {
  if (!isPlainObject(file) || file.format !== NOTE_FORMAT || !Number.isInteger(file.schemaVersion) || file.schemaVersion < 1 || !Array.isArray(file.blocks)) {
    throw new NoteDocumentError("invalid-note", `Invalid NoteFile: expected format '${NOTE_FORMAT}', schemaVersion >= 1, and blocks array.`)
  }
  if (!Number.isInteger(to) || to < 1) {
    throw new NoteDocumentError("invalid-note", "Target schemaVersion must be an integer >= 1.")
  }
  if (file.schemaVersion === to) return { ...file, blocks: [...file.blocks] }

  const byFrom = new Map<number, NoteMigration>()
  for (const m of migrations) {
    if (!m || !Number.isInteger(m.from) || m.from < 1 || typeof m.up !== "function" || typeof m.down !== "function") {
      throw new NoteDocumentError("invalid-note", "Each migration requires integer from >= 1, up(), and down().")
    }
    byFrom.set(m.from, m)
  }

  let version = file.schemaVersion
  let blocks = file.blocks
  const dir = to > version ? 1 : -1

  while (version !== to) {
    const stepFrom = dir === 1 ? version : version - 1
    const migration = byFrom.get(stepFrom)
    if (!migration) {
      throw new NoteDocumentError("migration-missing", `Missing migration for version ${stepFrom} -> ${stepFrom + 1}. Add a migration with from: ${stepFrom}.`)
    }
    let next: unknown
    try {
      next = dir === 1 ? migration.up(blocks) : migration.down(blocks)
    } catch (cause) {
      throw new NoteDocumentError("migration-failed", `Migration ${version} -> ${version + dir} failed. Fix the migration function.`, { cause })
    }
    if (!Array.isArray(next)) {
      throw new NoteDocumentError("migration-failed", `Migration ${version} -> ${version + dir} must return a blocks array.`)
    }
    blocks = next as NoteBlock[]
    version += dir
  }

  return { ...file, schemaVersion: to, blocks }
}

export function openNote(
  input: NoteFile | readonly NoteBlock[],
  options?: { migrations?: readonly NoteMigration[]; schemaVersion?: number; newId?: () => string },
): { doc: ProseMirrorNode; report: NoteOpenReport } {
  const targetVersion = options?.schemaVersion ?? NOTE_SCHEMA_VERSION
  if (!Number.isInteger(targetVersion) || targetVersion < 1) {
    throw new NoteDocumentError("invalid-note", "options.schemaVersion must be an integer >= 1.")
  }

  let sourceVersion = NOTE_SCHEMA_VERSION as number
  let blocks: readonly unknown[]
  let fileInput: NoteFile | null = null

  if (Array.isArray(input)) {
    blocks = input
  } else if (isPlainObject(input)) {
    if (
      input.format !== NOTE_FORMAT
      || !Number.isInteger(input.schemaVersion)
      || (input.schemaVersion as number) < 1
      || !Array.isArray(input.blocks)
      || (input.appliedOperations !== undefined && (!Array.isArray(input.appliedOperations) || !input.appliedOperations.every(id => typeof id === "string")))
    ) {
      throw new NoteDocumentError("invalid-note", `Invalid NoteFile: expected format '${NOTE_FORMAT}', schemaVersion >= 1, and blocks array.`)
    }
    sourceVersion = input.schemaVersion as number
    blocks = input.blocks
    fileInput = input as NoteFile
  } else {
    throw new NoteDocumentError("invalid-note", "Expected a NoteFile or an array of blocks.")
  }

  let migrated: [number, number] | null = null
  let newerThanReader = false
  let effectiveVersion = sourceVersion

  if (sourceVersion < targetVersion) {
    const baseFile: NoteFile = fileInput ?? { format: NOTE_FORMAT, schemaVersion: sourceVersion, blocks: blocks as NoteBlock[] }
    blocks = migrateNote(baseFile, targetVersion, options?.migrations ?? []).blocks
    migrated = [sourceVersion, targetVersion]
    effectiveVersion = targetVersion
  } else if (sourceVersion > targetVersion) {
    newerThanReader = true
  }

  const schema = noteSchema()
  const blockSchema = getNoteBlockSchema()
  const newId = options?.newId ?? defaultBlockId
  const encodeReport: EncodeReport = { unknownBlockIds: [], unknownInline: 0, preservedPropBlockIds: [] }
  const contentBlocks = blocks.length > 0 ? blocks : [{ id: newId(), type: "paragraph" }]
  const nodes = contentBlocks.map(b => blockToNodeLossless(b, schema, encodeReport, newId, blockSchema))
  const doc = schema.topNodeType.createChecked(null, schema.nodes.blockGroup.createChecked(null, nodes))

  return {
    doc,
    report: { schemaVersion: effectiveVersion, migrated, newerThanReader, ...encodeReport },
  }
}

export function noteBlocks(doc: ProseMirrorNode): NoteBlock[] {
  const group = doc.firstChild
  if (!group) return []
  const count = group.childCount
  const out = new Array<NoteBlock>(count)
  for (let i = 0; i < count; i++) {
    const child = group.child(i)
    let decoded = decodedBlockCache.get(child)
    if (decoded === undefined) {
      decoded = decodeNoteBlock(nodeToBlock(child, doc as any)) // eslint-disable-line @typescript-eslint/no-explicit-any
      decodedBlockCache.set(child, decoded)
    }
    out[i] = decoded
  }
  return out
}

/** A place where `findNoteText` found the text. `cell` is the row and the column in a table; `from` and `to` count in the cell. */
export type NoteTextHit = { blockId: string; from: number; to: number; pos: number; cell?: [number, number] }

export function extractBlockBodyText(body: ProseMirrorNode): string {
  let text = ""
  body.content.forEach(inline => {
    if (inline.isText) text += inline.text
    else if (inline.type.name === "hardBreak") text += "\n"
    else if (inline.isInline && inline.isAtom) text += "\uFFFC"
  })
  return text
}

export function findNoteText(
  doc: ProseMirrorNode,
  query: string,
  options?: { limit?: number; caseSensitive?: boolean },
): NoteTextHit[] {
  const limit = options?.limit !== undefined ? Math.max(0, options.limit) : 10_000
  if (!query || limit === 0) return []
  const caseSensitive = options?.caseSensitive === true
  const needle = caseSensitive ? query : query.toLowerCase()
  if (!needle) return []

  const results: NoteTextHit[] = []

  const search = (blockId: string, body: ProseMirrorNode, contentStart: number, cell?: [number, number]) => {
    const add = (from: number, to: number) => results.push({ blockId, from, to, pos: contentStart + from, ...(cell ? { cell } : {}) })
    const raw = extractBlockBodyText(body)
    if (!raw) return
    const haystack = caseSensitive ? raw : raw.toLowerCase()
    if (haystack.length === raw.length) {
      for (let idx = 0; results.length < limit; ) {
        const found = haystack.indexOf(needle, idx)
        if (found === -1) break
        add(found, found + needle.length)
        idx = found + needle.length
      }
      return
    }
    const starts: number[] = []
    const ends: number[] = []
    let lowered = ""
    for (let i = 0; i < raw.length; ) {
      const cp = raw.codePointAt(i) ?? 0
      const step = cp > 0xffff ? 2 : 1
      const folded = raw.slice(i, i + step).toLowerCase()
      for (let k = 0; k < folded.length; k++) {
        starts.push(i)
        ends.push(i + step)
      }
      lowered += folded
      i += step
    }
    for (let idx = 0; results.length < limit; ) {
      const found = lowered.indexOf(needle, idx)
      if (found === -1) break
      const from = starts[found]
      const to = ends[found + needle.length - 1]
      if (to > from) {
        add(from, to)
      }
      idx = found + needle.length
    }
  }

  doc.descendants((node, pos) => {
    if (results.length >= limit) return false
    if (node.type.name !== "blockContainer") return true
    const blockId = typeof node.attrs.id === "string" ? node.attrs.id : ""
    const body = node.firstChild
    if (blockId && body) {
      if (body.isTextblock) search(blockId, body, pos + 2)
      else if (body.type.name === "table") {
        body.forEach((row, rowPos, r) => row.forEach((cell, cellPos, c) => cell.forEach((text, textPos) => {
          if (results.length < limit && text.isTextblock) search(blockId, text, pos + 2 + rowPos + 1 + cellPos + 1 + textPos + 1, [r, c])
        })))
      }
    }
    return node.childCount > 1
  })
  return results
}
