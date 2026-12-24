/**
 * The note schema for a windowed editor: numbered lists count only the items that are in the DOM.
 *
 * BlockNote numbers a list with one decoration for each item, and it resolves a document position for each
 * one. Both costs grow with the square of the note. Here the previous siblings give the number.
 */
import { BlockNoteSchema, type Extension } from "@blocknote/core"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { mountedRanges, type BlockWindowState } from "./block-window.ts"

type ItemNumber = { from: number; to: number; index: number; isFirst: boolean; hasStart: boolean }
/** `done` holds the document and the ranges that `decorations` is complete for. */
type NumberState = { decorations: DecorationSet; done: { doc: ProseMirrorNode; ranges: BlockWindowState["ranges"] } | null }

const isNumbered = (block: ProseMirrorNode | null | undefined) => block?.firstChild?.type.name === "numberedListItem"

/** The number of each list item inside `ranges`. An item before a range still counts. */
function itemNumbers(doc: ProseMirrorNode, ranges: BlockWindowState["ranges"]): ItemNumber[] {
  const items: ItemNumber[] = []
  const last = new Map<ProseMirrorNode, { position: number; index: number }>()
  for (const { from, to } of ranges) doc.nodesBetween(from, to, (block, pos, parent, position) => {
    if (block.type.name === "blockContainer" && parent && isNumbered(block)) {
      const previous = last.get(parent)
      let first = position
      let index: number
      if (previous?.position === position - 1) {
        first = position - 1
        index = previous.index + 1
      } else {
        while (first > 0 && isNumbered(parent.child(first - 1))) first--
        index = (parent.child(first).firstChild!.attrs.start || 1) + position - first
      }
      last.set(parent, { position, index })
      items.push({
        from: pos + 1, to: pos + 1 + block.firstChild!.nodeSize,
        index, isFirst: first === position, hasStart: Boolean(block.firstChild!.attrs.start),
      })
    }
    return !block.isTextblock
  })
  return items
}

const sameRanges = (a: BlockWindowState["ranges"], b: BlockWindowState["ranges"]) =>
  a === b || (a.length === b.length && a.every((range, i) => range.from === b[i].from && range.to === b[i].to))

/** Brings the mapped decorations up to date. Unchanged numbers keep their decoration. */
function renumber(state: EditorState, value: NumberState): DecorationSet {
  const { doc } = state, ranges = mountedRanges(state)
  if (value.done?.doc === doc && sameRanges(value.done.ranges, ranges)) return value.decorations
  const stale = new Map(value.decorations.find().map(decoration => [decoration.from, decoration]))
  const missing: Decoration[] = []
  for (const { from, to, index, isFirst, hasStart } of itemNumbers(doc, ranges)) {
    const old = stale.get(from)
    if (old && old.to === to && old.spec.index === index && old.spec.isFirst === isFirst && old.spec.hasStart === hasStart) stale.delete(from)
    else missing.push(Decoration.node(from, to, { "data-index": String(index) }, { index, isFirst, hasStart }))
  }
  if (stale.size) value.decorations = value.decorations.remove([...stale.values()])
  if (missing.length) value.decorations = value.decorations.add(doc, missing)
  value.done = { doc, ranges }
  return value.decorations
}

/** Replaces the numbering plugin of BlockNote. The decorations have the same attributes and specs. */
function createWindowedNumberingPlugin(): Plugin<NumberState> {
  const key = new PluginKey<NumberState>("numbered-list-indexing-decorations")
  return new Plugin<NumberState>({
    key,
    state: {
      init: () => ({ decorations: DecorationSet.empty, done: null }),
      apply: (tr, value) => tr.docChanged
        ? { decorations: value.decorations.map(tr.mapping, tr.doc), done: null }
        : value,
    },
    props: {
      // The window plugin can come later in the plugin list, so its ranges are only known here.
      decorations: state => renumber(state, key.getState(state)!),
    },
  })
}

const windowedSchemas = new WeakMap<object, unknown>()

/** Returns `base` with list numbering that reads only the mounted blocks. `base` does not change. Each editor of a base shares it. */
export function windowedNoteSchema<Schema extends BlockNoteSchema<any, any, any>>(base: Schema): Schema { // eslint-disable-line @typescript-eslint/no-explicit-any
  const known = windowedSchemas.get(base) as Schema | undefined
  if (known) return known
  const { numberedListItem } = base.blockSpecs
  if (!numberedListItem?.extensions) return base
  const windowed = (extension: Extension): Extension => extension.key === "numbered-list-item-shortcuts"
    ? { ...extension, prosemirrorPlugins: [createWindowedNumberingPlugin()] }
    : extension
  const extensions = (numberedListItem.extensions as NonNullable<typeof numberedListItem.extensions>).map(
    (extension: Extension | ((options: any) => Extension)) => // eslint-disable-line @typescript-eslint/no-explicit-any
      typeof extension === "function" ? (options: unknown) => windowed(extension(options)) : windowed(extension),
  )
  const schema = BlockNoteSchema.create({
    blockSpecs: { ...base.blockSpecs, numberedListItem: { ...numberedListItem, extensions } },
    inlineContentSpecs: base.inlineContentSpecs,
    styleSpecs: base.styleSpecs,
  }) as unknown as Schema
  windowedSchemas.set(base, schema)
  return schema
}
