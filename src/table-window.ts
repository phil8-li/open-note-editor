/** Large tables keep the ordinary table view, colgroup, document and clipboard. Only row views change. */
import { DOMSerializer, type Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state"
import { CellSelection } from "@tiptap/pm/tables"
import { Decoration, DecorationSet, type DecorationSource, type EditorView, type NodeView } from "@tiptap/pm/view"
import { BLOCK_WINDOW_KEY, COMPOSITION_READ_MS, jumpToNoteEdge, mountedRanges, scrollerOf } from "./block-window.ts"

const THRESHOLD = 2_000
const INITIAL_ROWS = 60
const ROW_HEIGHT = 39
const PRINT_LIMIT = 10_000

type Range = [number, number] // inclusive row indexes
type Table = { pos: number; node: ProseMirrorNode; viewport: Range; ranges: Range[] }
type WindowState = { tables: Table[]; focus: number | null; print: boolean; decorations: DecorationSet }
type Meta = { pos?: number; viewport?: Range; focus?: number | null; print?: boolean }
export const TABLE_WINDOW_KEY = new PluginKey<WindowState>("one-table-window")

/** A connected group of rowspans must be shown or hidden as a unit, even when spans overlap. */
function rowIndex(table: ProseMirrorNode) {
  const spans: Range[] = [], offsets: number[] = []
  let end = -1
  table.forEach((row, offset, i) => {
    offsets.push(offset)
    let last = i
    row.forEach(cell => { last = Math.max(last, i + (cell.attrs.rowspan || 1) - 1) })
    if (last <= end || last === i) return
    if (i <= end) spans.at(-1)![1] = last
    else spans.push([i, last])
    end = last
  })
  offsets.push(table.content.size)
  return { offsets, spans }
}

function mergeRanges(wanted: Range[], spans: Range[], last: number) {
  const ranges: Range[] = []
  for (let [start, end] of wanted.sort((a, b) => a[0] - b[0])) {
    for (const [from, to] of spans) {
      if (from > end) break
      if (to >= start) { start = Math.min(start, from); end = Math.max(end, to) }
    }
    const prev = ranges.at(-1)
    if (prev && start <= prev[1] + 1) prev[1] = Math.min(last, Math.max(end, prev[1]))
    else ranges.push([Math.max(0, start), Math.min(last, end)])
  }
  return ranges
}

export function createTableWindowPlugin(): Plugin<WindowState> {
  const heights = new WeakMap<ProseMirrorNode, number>()
  const indexes = new WeakMap<ProseMirrorNode, ReturnType<typeof rowIndex>>()
  const build = (state: EditorState, prev?: WindowState, tr?: Transaction): WindowState => {
    const { doc, selection } = state, meta = tr?.getMeta(TABLE_WINDOW_KEY) as Meta | undefined
    const print = meta?.print ?? prev?.print ?? false
    let focus = prev?.focus ?? null
    if (tr?.docChanged && focus !== null) {
      const moved = tr.mapping.mapResult(focus)
      focus = moved.deleted ? null : moved.pos
    }
    if (meta?.focus !== undefined) focus = meta.focus
    // CellSelection's ordinary anchor and head are both in the head cell.
    const ends = selection instanceof CellSelection ? [selection.$anchorCell, selection.$headCell] : [selection.$anchor, selection.$head]
    if (focus !== null) ends.push(doc.resolve(focus))
    const tables: Table[] = [], decorations: Decoration[] = []
    const previous = new Map(prev?.tables.map(table => [tr?.mapping.map(table.pos) ?? table.pos, table]))
    for (const range of mountedRanges(state)) doc.nodesBetween(range.from, range.to, (node, pos) => {
      if (node.type.name !== "table") return !node.isTextblock
      if (node.childCount <= THRESHOLD) return false
      const last = node.childCount - 1, old = previous.get(pos)
      let viewport: Range = old?.viewport ?? [0, INITIAL_ROWS - 1]
      if (old && tr?.docChanged && old.node.childCount !== node.childCount) {
        const at = old.pos + 1 + indexes.get(old.node)!.offsets[viewport[0]]
        const $moved = doc.resolve(tr.mapping.map(at))
        if ($moved.parent === node) viewport = [$moved.index(), $moved.index() + INITIAL_ROWS]
      }
      if (meta?.pos === pos && meta.viewport?.every(Number.isSafeInteger)) viewport = meta.viewport
      const firstRow = Math.max(0, Math.min(viewport[0], last))
      viewport = [firstRow, Math.max(firstRow, Math.min(viewport[1], last))]
      const wanted: Range[] = [print && node.childCount <= PRINT_LIMIT ? [0, last] : viewport]
      for (const $end of ends) {
        if ($end.pos <= pos || $end.pos >= pos + node.nodeSize) continue
        for (let depth = $end.depth; depth > 0; depth--) if ($end.node(depth) === node) {
          const row = $end.index(depth)
          wanted.push([row - 2, row + 2])
          break
        }
      }
      let index = indexes.get(node)
      if (!index) indexes.set(node, index = rowIndex(node))
      const { offsets, spans } = index, ranges = mergeRanges(wanted, spans, last)
      tables.push({ pos, node, viewport, ranges })
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { "data-one-table-window": "" }))
      // The first empty tr reserves the whole gap. The rest have no layout box or contentDOM.
      // An inline decoration is clipped by ProseMirror to each row, without one decoration per row.
      let first = 0
      for (const [start, end] of [...ranges, [node.childCount, node.childCount]]) {
        if (first < start) {
          let height = 0
          for (let i = first; i < start; i++) height += heights.get(node.child(i)) ?? ROW_HEIGHT
          const from = pos + 1 + offsets[first], next = pos + 1 + offsets[first + 1], to = pos + 1 + offsets[start]
          decorations.push(Decoration.inline(from, next, {}, { rowGap: height }))
          if (next < to) decorations.push(Decoration.inline(next, to, {}, { rowGap: 0 }))
        }
        first = end + 1
      }
      return false
    })
    return { tables, print, focus, decorations: DecorationSet.create(doc, decorations) }
  }
  return new Plugin({
    key: TABLE_WINDOW_KEY,
    state: {
      init: (_, state) => build(state),
      apply(tr, prev, old, state) {
        // A scroll of the block window can expose a new table without a document change.
        const blocksMoved = BLOCK_WINDOW_KEY.getState(old)?.ranges !== BLOCK_WINDOW_KEY.getState(state)?.ranges
        if (tr.docChanged || blocksMoved || tr.getMeta(TABLE_WINDOW_KEY) || tr.selectionSet && prev.tables.length) return build(state, prev, tr)
        return prev
      },
    },
    props: {
      decorations: state => TABLE_WINDOW_KEY.getState(state)?.decorations,
      handleKeyDown: (view, event) => {
        const { head } = view.state.selection
        return !!TABLE_WINDOW_KEY.getState(view.state)?.tables.some(({ pos, node }) => head > pos && head < pos + node.nodeSize)
          && jumpToNoteEdge(view, event)
      },
      nodeViews: { tableRow: (node, view, _getPos, _outer, inner) => rowView(node, view, inner) },
    },
    view: view => trackRows(view, heights),
  })
}

function gapHeight(inner: DecorationSource) {
  let height: number | undefined
  inner.forEachSet(set => {
    const [gap] = set.find(0, 0, spec => spec.rowGap !== undefined)
    if (gap) height = gap.spec.rowGap
  })
  return height
}

function rowView(node: ProseMirrorNode, view: EditorView, inner: DecorationSource): NodeView {
  const doc = view.dom.ownerDocument, height = gapHeight(inner)
  if (height === undefined) {
    const { dom, contentDOM } = DOMSerializer.renderSpec(doc, node.type.spec.toDOM!(node))
    return { dom, contentDOM, update: (next, _outer, inner) => next.sameMarkup(node) && gapHeight(inner) === undefined }
  }
  const dom = doc.createElement("tr")
  dom.setAttribute("data-one-far-row", "")
  dom.setAttribute("aria-hidden", "true")
  if (height) dom.style.height = `${height}px`
  else dom.style.display = "none"
  return { dom, ignoreMutation: () => true, update: (next, _outer, inner) => next.type === node.type && gapHeight(inner) === height }
}

function trackRows(view: EditorView, heights: WeakMap<ProseMirrorNode, number>) {
  const doc = view.dom.ownerDocument, win = doc.defaultView!
  let frame = 0, destroyed = false, composed = false, settleUntil = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const current = () => TABLE_WINDOW_KEY.getState(view.state)
  const send = (meta: Meta) => view.dispatch(view.state.tr.setMeta(TABLE_WINDOW_KEY, meta).setMeta("addToHistory", false))
  const schedule = () => {
    if (!destroyed && !frame && current()?.tables.length) frame = win.requestAnimationFrame(check)
  }
  const frozen = () => view.composing || composed || Date.now() < settleUntil
  const syncFocus = () => {
    const state = current()
    if (!state?.tables.length || frozen()) return
    const row = view.root.activeElement?.closest("tr")
    const focus = row && view.dom.contains(row) ? view.posAtDOM(row, 0) : null
    if (focus !== state.focus) send({ focus })
  }
  const check = () => {
    frame = 0
    if (!current()?.tables.length || current()?.print) return
    // Some input methods end silently. A scroll or resize during the settle delay must not shorten it.
    if (view.composing) composed = true
    else if (composed) compositionEnd()
    if (frozen()) {
      clearTimeout(timer)
      timer = setTimeout(schedule, view.composing ? COMPOSITION_READ_MS : settleUntil - Date.now())
      return
    }
    syncFocus()
    const scroll = scrollerOf(view.dom)
    const box = scroll === doc.scrollingElement ? { top: 0, bottom: win.innerHeight } : scroll.getBoundingClientRect()
    const top = Math.max(0, box.top), bottom = Math.min(win.innerHeight, box.bottom), size = bottom - top
    if (size <= 0) return
    for (const { pos, node, ranges, viewport } of current()?.tables ?? []) {
      if (ranges.length === 1 && ranges[0][0] === 0 && ranges[0][1] === node.childCount - 1) continue
      const root = view.nodeDOM(pos) as HTMLElement | null
      const body = root?.querySelector("tbody")
      if (!body) continue
      const bounds = body.getBoundingClientRect()
      if (bounds.bottom < top - size || bounds.top > bottom + size) continue
      const rows = body.rows
      // Measure only live rows. A jump into a gap uses its fraction of the spacer height.
      const locate = (y: number) => {
        let i = 0, start = bounds.top
        for (const [first, last] of [...ranges, [node.childCount, node.childCount]]) {
          const end = first === node.childCount ? bounds.bottom : rows[first].getBoundingClientRect().top
          if (i < first && y < end) {
            const height = (end - start) / (first - i)
            const index = height > 0 ? i + Math.max(0, Math.floor((y - start) / height)) : i
            return { index, top: start + (index - i) * height }
          }
          if (first === node.childCount) break
          for (i = first; i <= last; i++) {
            const rect = rows[i].getBoundingClientRect()
            if (rect.height) heights.set(node.child(i), rect.height)
            start = rect.bottom
            if (y < start) return { index: i, top: rect.top }
          }
        }
        return { index: node.childCount - 1, top: bounds.bottom }
      }
      if (locate(top - size / 2).index >= viewport[0] && locate(bottom + size / 2).index <= viewport[1]) continue
      const next: Range = [locate(top - 1.5 * size).index, locate(bottom + 1.5 * size).index]
      // A newly visible row can wrap to many lines. Keep the row at the top in place, or
      // keep the bottom visible when jumping to the end with the scrollbar.
      const anchor = locate(top)
      send({ pos, viewport: next })
      if (destroyed) return
      if (!body.isConnected || bounds.top >= top) continue
      const delta = bounds.bottom <= bottom ? body.getBoundingClientRect().bottom - bounds.bottom
        : rows[anchor.index].getBoundingClientRect().top - anchor.top
      if (Math.abs(delta) >= 0.5) scroll.scrollTo({ top: scroll.scrollTop + delta, behavior: "instant" })
    }
  }
  const compositionEnd = () => {
    composed = false
    settleUntil = Date.now() + COMPOSITION_READ_MS
    schedule()
  }
  const beforePrint = () => { if (current()?.tables.length && !frozen()) send({ print: true }) }
  const afterPrint = () => { if (current()?.print) send({ print: false }) }
  const observer = win.ResizeObserver ? new win.ResizeObserver(schedule) : null
  observer?.observe(view.dom)
  win.addEventListener("scroll", schedule, { capture: true, passive: true })
  win.addEventListener("resize", schedule)
  win.addEventListener("beforeprint", beforePrint)
  win.addEventListener("afterprint", afterPrint)
  view.dom.addEventListener("focusin", syncFocus)
  view.dom.addEventListener("focusout", schedule)
  view.dom.addEventListener("compositionend", compositionEnd)
  schedule()
  return {
    update(_view: EditorView, prev: EditorState) { if (current() !== TABLE_WINDOW_KEY.getState(prev)) schedule() },
    destroy() {
      destroyed = true
      win.cancelAnimationFrame(frame)
      clearTimeout(timer)
      observer?.disconnect()
      win.removeEventListener("scroll", schedule, true)
      win.removeEventListener("resize", schedule)
      win.removeEventListener("beforeprint", beforePrint)
      win.removeEventListener("afterprint", afterPrint)
      view.dom.removeEventListener("focusin", syncFocus)
      view.dom.removeEventListener("focusout", schedule)
      view.dom.removeEventListener("compositionend", compositionEnd)
    },
  }
}
