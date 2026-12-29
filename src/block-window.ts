/**
 * Mounts only the top-level blocks of a long note that a reader or writer needs now.
 *
 * The document, the selection and the undo history stay complete. A block outside the window keeps one
 * empty hidden element, and the first element of each hidden run takes the height of the whole run, so
 * the scrollbar stays useful. Always mounted: the blocks near the viewport, the blocks near both ends of
 * the selection, and the block that holds the focused element.
 *
 * Window state lives in plugin state and transaction metadata only. It never adds a step, a history
 * entry or saved data. While an input method composes a word, the viewport range does not move.
 */
import { DOMSerializer, type DOMOutputSpec, type Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type DecorationSource, type EditorView, type NodeView } from "@tiptap/pm/view"

export type BlockWindowOptions = {
  /** Top-level block count above which the window starts. It ends below 90% of this count. Default 2,000. */
  threshold?: number
  /** Extra height mounted on each side of the viewport, in viewport heights. Never under 1,250 px. Default 1.5. */
  overscan?: number
  /** Blocks mounted on each side of both selection ends. Default 8. */
  caretMargin?: number
  /** The largest note, in top-level blocks, that prints in full. Default 10,000. */
  printLimit?: number
}

export type BlockWindowState = {
  on: boolean
  /** First and last top-level block index mounted for the viewport. */
  viewport: [number, number]
  /** Every mounted range, in document order and without overlap. One range over the whole note when off. */
  ranges: { from: number; to: number; firstIndex: number; lastIndex: number }[]
}

type MountedRange = BlockWindowState["ranges"][number]

type WindowState = BlockWindowState & {
  /**
   * One inline decoration for each range. Node views read it to learn whether they are mounted. ProseMirror
   * redraws a block only when its node or its decorations change, so the whole note has one when off too:
   * without it, no block would notice that the window starts or ends.
   */
  decorations: DecorationSet
  /** A position in the block that holds the focused element, or null when the note text has focus. */
  focus: number | null
  /** True while the browser prepares a printout. */
  all: boolean
}

type WindowMeta = { viewport?: [number, number]; focus?: number | null; all?: boolean }

export const BLOCK_WINDOW_KEY = /* @__PURE__ */ new PluginKey<BlockWindowState>("one-block-window")

const INITIAL_BLOCKS = 40
/** How many blocks one edit may add to the viewport range, and how long the range may grow before it is placed again. */
const GROW_BLOCKS = 40
/** `fast-justify` looks for text up to 1,200 px outside the viewport. Those blocks must have a layout. */
const MIN_OVERSCAN_PX = 1250
const MOUNTED = { mounted: true }

/** ProseMirror reads the composed text back up to 20 ms after a composition ends. */
export const COMPOSITION_READ_MS = 40
const COMPOSITION_LIMIT_MS = 30_000

/**
 * Resolves once no input method composes a word in `view` and the word is in the document. A new word can
 * start at once, so it checks again. Rejects on abort, or after `limit` ms.
 *
 * It asks again and again, because ProseMirror also ends a composition without a `compositionend` event: on a
 * key or an input event that is not part of the composition, on a drag, and after a timeout on Android.
 */
export async function compositionSettled(view: Pick<EditorView, "composing">, signal: AbortSignal, limit = COMPOSITION_LIMIT_MS): Promise<void> {
  const deadline = Date.now() + limit
  const pause = () => new Promise(resolve => setTimeout(resolve, COMPOSITION_READ_MS))
  signal.throwIfAborted()
  while (view.composing) {
    if (Date.now() >= deadline) throw new Error("The current word was not finished in time.")
    await pause()
    signal.throwIfAborted()
    if (view.composing) continue
    await pause()
    signal.throwIfAborted()
  }
}

const blockCount = (doc: ProseMirrorNode) => doc.firstChild?.childCount ?? 0

/** Index of the top-level block at `pos`. A position between two blocks belongs to the second one. */
function indexAt(group: ProseMirrorNode, pos: number): number {
  let end = 1
  for (let i = 0; i < group.childCount; i++) {
    end += group.child(i).nodeSize
    if (pos < end) return i
  }
  return Math.max(0, group.childCount - 1)
}

function positionOf(group: ProseMirrorNode, index: number): number {
  let pos = 1
  for (let i = 0; i < index; i++) pos += group.child(i).nodeSize
  return pos
}

function indexOfId(group: ProseMirrorNode, id: unknown, hint: number): number {
  if (hint < group.childCount && group.child(hint).attrs.id === id) return hint
  for (let i = 0; i < group.childCount; i++) if (group.child(i).attrs.id === id) return i
  return -1
}

/** Whole indexes inside the note, in order. */
function clampRange([a, b]: [number, number], last: number): [number, number] {
  const clamp = (index: number) => Math.max(0, Math.min(last, Math.trunc(index)))
  return [clamp(Math.min(a, b)), clamp(Math.max(a, b))]
}

function wholeNote(doc: ProseMirrorNode): MountedRange[] {
  const count = blockCount(doc)
  return count ? [{ from: 1, to: 1 + doc.firstChild!.content.size, firstIndex: 0, lastIndex: count - 1 }] : []
}

/** Merges the wanted index ranges and finds their positions in one walk over the note. */
function placeRanges(group: ProseMirrorNode, wanted: [number, number][]): MountedRange[] {
  const last = group.childCount - 1
  const merged: [number, number][] = []
  for (const [first, end] of wanted.map(range => clampRange(range, last)).sort((a, b) => a[0] - b[0])) {
    const previous = merged.at(-1)
    if (previous && first <= previous[1] + 1) previous[1] = Math.max(previous[1], end)
    else merged.push([first, end])
  }
  let index = 0
  let pos = 1
  return merged.map(([firstIndex, lastIndex]) => {
    for (; index < firstIndex; index++) pos += group.child(index).nodeSize
    const from = pos
    for (; index <= lastIndex; index++) pos += group.child(index).nodeSize
    return { from, to: pos, firstIndex, lastIndex }
  })
}

/**
 * Keeps the viewport on the same blocks when a transaction adds or removes blocks above it. If the first block
 * is gone, the range starts where it was: at the seam of a deletion, or inside the blocks that replaced it.
 * Blocks that are added inside the range make it longer, so new lines do not push a visible block out at its end.
 */
function mapViewport(tr: Transaction, [first, last]: [number, number]): [number, number] {
  const before = tr.before.firstChild!, after = tr.doc.firstChild!
  const same = (index: number) => index < before.childCount && index < after.childCount
    && before.child(index).attrs.id === after.child(index).attrs.id
  if (before.childCount === after.childCount && same(first) && same(last)) return [first, last]
  const pos = positionOf(before, Math.min(first, before.childCount))
  const moved = tr.mapping.mapResult(pos, 1), end = indexAt(after, moved.pos)
  const start = moved.deletedAfter ? Math.min(end, Math.max(first, indexAt(after, tr.mapping.map(pos, -1)))) : end
  const length = last - first, tail = indexAt(after, Math.max(1, tr.mapping.map(positionOf(before, Math.min(last + 1, before.childCount)), -1) - 1))
  return [start, start + Math.max(length, Math.min(length + GROW_BLOCKS, tail - start))]
}

const windowState = (state: EditorState) => BLOCK_WINDOW_KEY.getState(state) as WindowState | undefined

/** The ranges of top-level blocks that are in the DOM. The whole document when no window is active. */
export function mountedRanges(state: EditorState): BlockWindowState["ranges"] {
  return windowState(state)?.ranges ?? wholeNote(state.doc)
}

function isMounted(state: WindowState | undefined, inner: DecorationSource): boolean {
  if (!state?.on) return true
  let mounted = false
  // A range covers whole blocks, so its decoration always starts at 0 inside a block.
  inner.forEachSet(set => { if (!mounted && set.find(0, 0, spec => spec.mounted).length) mounted = true })
  return mounted
}

/** A rough height for a block that was never on screen. The measured height replaces it later. */
function estimateHeight(block: ProseMirrorNode, width: number): number {
  let height = 0
  block.forEach(part => {
    if (part.isTextblock) {
      if (part.type.spec.code) height += 30 + 21 * part.textContent.split("\n").length
      else {
        const wide = (part.firstChild?.text?.charCodeAt(0) ?? 0) >= 0x2e80
        height += 8 + 25 * Math.max(1, Math.ceil(part.content.size * (wide ? 16 : 7.6) / Math.max(120, width)))
      }
    } else if (part.type.name === "table") height += 24 + 38 * part.childCount
    else if (part.childCount) part.forEach(child => { height += estimateHeight(child, width) })
    else height += 40
  })
  return height
}

type Spacer = { el: HTMLElement; first: number; last: number; sum: number; height: number }
/** A visible block and its distance from the start of the scrolled content. */
type Anchor = { id: unknown; index: number; el: HTMLElement | null; y: number }
/** What the reader sees at the moment the window starts. */
type Entry = { id: unknown; index: number; focus: number | null }
type Shared = {
  /** The element of each top-level block, mounted or not. */
  elements: WeakMap<ProseMirrorNode, HTMLElement>
  enter: (() => Entry | null) | null
}

export function createBlockWindowPlugin(options: BlockWindowOptions = {}): Plugin<BlockWindowState> {
  /** Not a number gives the default. The caret block itself is always mounted, so no margin is under 0. */
  const option = (value: number | undefined, fallback: number, least = 0) =>
    value === undefined || Number.isNaN(value) ? fallback : Math.max(least, value)
  const threshold = option(options.threshold, 2000, 1), overscan = option(options.overscan, 1.5)
  const caretMargin = option(options.caretMargin, 8), printLimit = option(options.printLimit, 10_000)
  const shared: Shared = { elements: new WeakMap(), enter: null }

  const build = (doc: ProseMirrorNode, selection: Selection, on: boolean, viewport: [number, number], focus: number | null, all: boolean, prev?: WindowState): WindowState => {
    const mark = (ranges: MountedRange[]) =>
      DecorationSet.create(doc, ranges.map(({ from, to }) => Decoration.inline(from, to, {}, MOUNTED)))
    if (!on) {
      const ranges = wholeNote(doc)
      return { on, viewport, ranges, decorations: mark(ranges), focus: null, all }
    }
    const group = doc.firstChild!
    const around = (pos: number, margin: number): [number, number] => {
      const index = indexAt(group, pos)
      return [index - margin, index + margin]
    }
    const ranges = all ? wholeNote(doc) : placeRanges(group, [
      viewport,
      around(selection.anchor, caretMargin),
      ...(selection.empty ? [] : [around(selection.head, caretMargin)]),
      ...(focus === null ? [] : [around(focus, 0)]),
    ])
    // Equal ranges keep their identity, so a caret move inside the window changes no node view.
    if (prev?.on && prev.ranges.length === ranges.length && ranges.every((range, i) =>
      range.from === prev.ranges[i].from && range.to === prev.ranges[i].to && range.firstIndex === prev.ranges[i].firstIndex)) {
      return { on, viewport, ranges: prev.ranges, decorations: prev.decorations, focus, all }
    }
    return { on, viewport, ranges, decorations: mark(ranges), focus, all }
  }

  return new Plugin<BlockWindowState>({
    key: BLOCK_WINDOW_KEY,
    state: {
      init: (_, state) => build(state.doc, state.selection ?? Selection.atStart(state.doc), blockCount(state.doc) > threshold,
        [0, INITIAL_BLOCKS], null, false),
      apply(tr, value) {
        const prev = value as WindowState
        const meta = tr.getMeta(BLOCK_WINDOW_KEY) as WindowMeta | undefined
        if (!meta && !tr.docChanged && !(prev.on && tr.selectionSet)) return prev
        const count = blockCount(tr.doc)
        const on = prev.on ? count >= threshold * 0.9 : count > threshold
        if (!on) return build(tr.doc, tr.selection, on, prev.viewport, null, false)

        let { viewport, focus } = prev
        if (!prev.on) {
          const entry = shared.enter?.() ?? null
          const seen = entry ? indexOfId(tr.doc.firstChild!, entry.id, entry.index) : -1
          const middle = seen >= 0 ? seen : indexAt(tr.doc.firstChild!, tr.selection.head)
          viewport = [middle - INITIAL_BLOCKS / 2, middle + INITIAL_BLOCKS]
          focus = entry?.focus ?? null
        } else if (tr.docChanged) viewport = mapViewport(tr, viewport)
        if (focus !== null && tr.docChanged) {
          const moved = tr.mapping.mapResult(focus, 1)
          focus = moved.deleted ? null : moved.pos
        }
        if (meta?.focus !== undefined) focus = meta.focus
        if (meta?.viewport && !meta.viewport.some(Number.isNaN)) viewport = meta.viewport
        return build(tr.doc, tr.selection, on, clampRange(viewport, count - 1), focus,
          meta?.all ?? prev.all, tr.docChanged ? undefined : prev)
      },
    },
    props: {
      decorations: state => windowState(state)?.decorations,
      // Scroll anchoring of the browser would correct a second time what `hold` corrects below.
      attributes: (state): Record<string, string> => windowState(state)?.on
        ? { "data-one-windowed": "true", style: "overflow-anchor:none" } : {},
      nodeViews: { blockContainer: (node, view, _getPos, _outer, inner) => blockView(node, view, inner, shared) },
      handleKeyDown: (view, event) => Boolean(windowState(view.state)?.on) && jumpToNoteEdge(view, event),
    },
    view: view => trackViewport(view, shared, { overscan, printLimit }),
  })
}

/** The last parameter is missing in the type. ProseMirror uses it to reject markup that came from attributes. */
const renderSpec = DOMSerializer.renderSpec as unknown as (
  doc: Document, spec: DOMOutputSpec, xmlNamespace: string | null, attrs: ProseMirrorNode["attrs"],
) => { dom: HTMLElement; contentDOM?: HTMLElement }

function blockView(node: ProseMirrorNode, view: EditorView, inner: DecorationSource, { elements }: Shared): NodeView {
  if (isMounted(windowState(view.state), inner)) {
    // The call that ProseMirror makes for a node without a node view, so the markup is the same.
    const { dom, contentDOM } = renderSpec(document, node.type.spec.toDOM!(node), null, node.attrs)
    elements.set(node, dom)
    return {
      dom, contentDOM,
      update(next, _outer, nextInner) {
        if (!next.sameMarkup(node) || !isMounted(windowState(view.state), nextInner)) return false
        elements.set(next, dom)
        return true
      },
    }
  }
  const dom = document.createElement("div")
  dom.setAttribute("data-node-type", "blockOuter")
  dom.setAttribute("data-one-far", "")
  dom.style.display = "none"
  const place = (block: ProseMirrorNode) => {
    dom.setAttribute("data-id", String(block.attrs.id))
    elements.set(block, dom)
  }
  place(node)
  return {
    dom,
    ignoreMutation: () => true,
    update(next, _outer, nextInner) {
      if (next.type !== node.type || isMounted(windowState(view.state), nextInner)) return false
      place(next)
      return true
    },
  }
}

/**
 * Mod+Home, Mod+End and, on Apple devices, Mod+ArrowUp and Mod+ArrowDown. The browser would stop at the
 * edge of the mounted range, because it cannot see the blocks behind it.
 */
export function jumpToNoteEdge(view: EditorView, event: KeyboardEvent): boolean {
  if (view.composing || event.altKey || event.metaKey === event.ctrlKey) return false
  const arrow = event.metaKey && !event.shiftKey
  const start = event.key === "Home" || (arrow && event.key === "ArrowUp")
  if (!start && event.key !== "End" && !(arrow && event.key === "ArrowDown")) return false
  const { doc, selection } = view.state
  const edge = start ? Selection.atStart(doc) : Selection.atEnd(doc)
  view.dispatch(view.state.tr
    .setSelection(event.shiftKey ? TextSelection.between(selection.$anchor, edge.$head, start ? 1 : -1) : edge)
    .scrollIntoView())
  return true
}

/** The nearest element that scrolls the note vertically. */
export function scrollerOf(el: HTMLElement): HTMLElement {
  const doc = el.ownerDocument
  const root = (doc.scrollingElement ?? doc.documentElement) as HTMLElement
  for (let node = el.parentElement; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
    const overflow = doc.defaultView!.getComputedStyle(node).overflowY
    if (overflow === "auto" || overflow === "scroll" || overflow === "overlay") return node
  }
  return root
}

/** Moves the window with the viewport and keeps what the reader sees in place while heights settle. */
function trackViewport(view: EditorView, shared: Shared, { overscan, printLimit }: { overscan: number; printLimit: number }) {
  const doc = view.dom.ownerDocument
  const win = doc.defaultView
  let destroyed = false
  let frame = 0
  let composed = false
  let edited = false
  /** The length of the viewport range when it was last placed from real positions. */
  let placed = 0
  let compositionTimer: ReturnType<typeof setTimeout> | undefined
  let heights = new WeakMap<ProseMirrorNode, number>()
  let estimates = new WeakMap<ProseMirrorNode, number>()
  let width = 0
  let spacers: Spacer[] = []
  let anchors: Anchor[] = []
  let shownGroup: ProseMirrorNode | null = null
  let groupEl: HTMLElement | null = null
  let scroller: HTMLElement | null = null

  const current = () => windowState(view.state)
  const group = () => view.state.doc.firstChild!
  const metaTransaction = (meta: WindowMeta) => view.state.tr.setMeta(BLOCK_WINDOW_KEY, meta).setMeta("addToHistory", false)

  const elementAt = (parent: ProseMirrorNode, index: number): HTMLElement | null => {
    const node = parent.child(index)
    const known = shared.elements.get(node)
    if (known?.isConnected) return known
    // ProseMirror keeps the element of an equal block without telling its node view about the new node.
    const found = view.nodeDOM(positionOf(parent, index))
    if (found?.nodeType !== 1) return null
    shared.elements.set(node, found as HTMLElement)
    return found as HTMLElement
  }

  const heightOf = (node: ProseMirrorNode) => {
    const measured = heights.get(node) ?? estimates.get(node)
    if (measured !== undefined) return measured
    const height = estimateHeight(node, width || 700)
    estimates.set(node, height)
    return height
  }

  /** The offset between viewport coordinates and the start of the scrolled content. */
  const origin = () => {
    if (!scroller) return 0
    const root = scroller === doc.scrollingElement || scroller === doc.documentElement
    return (root ? 0 : scroller.getBoundingClientRect().top) - scroller.scrollTop
  }

  /** The visible part of the scroll container in viewport coordinates, or null when nothing can show. */
  const band = (): { top: number; bottom: number } | null => {
    if (!win || !scroller) return null
    const root = scroller === doc.scrollingElement || scroller === doc.documentElement
    const box = root ? { top: 0, bottom: win.innerHeight } : scroller.getBoundingClientRect()
    const top = Math.max(0, box.top), bottom = Math.min(win.innerHeight, box.bottom)
    return bottom > top ? { top, bottom } : null
  }

  const setHeight = (spacer: Spacer, height: number) => {
    spacer.height = height
    const value = `${height}px`
    if (spacer.el.style.height !== value) spacer.el.style.height = value
  }

  /**
   * Puts the first remembered block back where it was. The hidden run above it absorbs the difference, so a
   * smooth or momentum scroll goes on. The scroll position changes only if that run would become more than
   * twice as tall or as short as its blocks, if there is no run above, or if `resize` is false.
   */
  const hold = (resize: boolean) => {
    if (!scroller) return
    const parent = group()
    for (const anchor of anchors) {
      const index = indexOfId(parent, anchor.id, anchor.index)
      const el = index < 0 ? null : anchor.el?.isConnected ? anchor.el : elementAt(parent, index)
      if (!el || el.hasAttribute("data-one-far")) continue
      const delta = el.getBoundingClientRect().top - origin() - anchor.y
      if (Math.abs(delta) < 0.05) return
      const above = resize ? spacers.findLast(spacer => spacer.last < index) : undefined
      const height = above ? above.height - delta : 0
      if (above && height >= above.sum / 2 && height <= above.sum * 2) return setHeight(above, height)
      if (above) {
        // Start again from the real estimate, and let the scroll position take all of the difference.
        const correction = above.sum - above.height
        setHeight(above, above.sum)
        scrollBy(delta + correction)
      } else scrollBy(delta)
      return
    }
  }
  const scrollBy = (delta: number) => {
    if (Math.abs(delta) < 0.5) return
    scroller!.scrollTo({ top: scroller!.scrollTop + delta, behavior: "instant" })
    for (const anchor of anchors) anchor.y += delta
  }

  /** Gives each hidden run its height. Runs that kept the same blocks keep their element, sum and height. */
  const sync = () => {
    const state = current()
    if (!state) return
    if (!state.on && !spacers.length) {
      shownGroup = null
      anchors = []
      return
    }
    const parent = group(), before = shownGroup
    const next: Spacer[] = []
    const kept = new Set<Spacer>()
    const add = (first: number, last: number) => {
      if (first > last) return
      const el = elementAt(parent, first)
      if (!el) return
      const old = before && spacers.find(spacer => spacer.last - spacer.first === last - first
        && spacer.sum >= 0 && before.child(spacer.first) === parent.child(first))
      let same = Boolean(old)
      for (let i = 0; same && i <= last - first; i++) same = before!.child(old!.first + i) === parent.child(first + i)
      if (old && same) {
        kept.add(old)
        next.push({ ...old, el, first, last })
        return
      }
      let sum = 0
      for (let i = first; i <= last; i++) sum += heightOf(parent.child(i))
      next.push({ el, first, last, sum, height: sum })
    }
    if (state.on) {
      let index = 0
      for (const range of state.ranges) {
        add(index, range.firstIndex - 1)
        index = range.lastIndex + 1
      }
      add(index, parent.childCount - 1)
    }
    const shown = new Set(next.map(spacer => spacer.el))
    for (const { el } of spacers) if (!shown.has(el)) {
      el.style.display = "none"
      el.style.height = ""
      el.removeAttribute("aria-hidden")
    }
    for (const spacer of next) {
      if (spacer.el.style.display !== "block") spacer.el.style.display = "block"
      spacer.el.setAttribute("aria-hidden", "true")
      setHeight(spacer, spacer.height)
    }

    // Reading a layout here is only worth it when something above the first visible block changed.
    const [anchor] = anchors
    let steady = !anchor || Boolean(before && anchor.index < parent.childCount && parent.child(anchor.index).attrs.id === anchor.id
      && spacers.filter(spacer => spacer.last < anchor.index).every(spacer => kept.has(spacer))
      && next.filter(spacer => spacer.last < anchor.index).length === spacers.filter(spacer => spacer.last < anchor.index).length)
    for (let i = 0; steady && anchor && i < anchor.index; i++) steady = before!.child(i) === parent.child(i)
    spacers = next
    shownGroup = parent
    if (!steady) hold(true)
    if (!state.on) {
      shownGroup = null
      anchors = []
    }
  }

  /** Finds the elements around the note. False when the note is hidden or not in a page. */
  const attach = (): boolean => {
    if (!win || destroyed || !view.dom.isConnected || !blockCount(view.state.doc)) return false
    const parent = elementAt(group(), 0)?.parentElement ?? null
    if (!parent || !parent.getClientRects().length) return false
    if (parent !== groupEl || !scroller?.isConnected) {
      groupEl = parent
      scroller = scrollerOf(parent)
      observer?.disconnect()
      // Anything that grows above the note, inside the same scroll container, also grows one of these.
      for (let el: HTMLElement | null = parent; el && el !== scroller; el = el.parentElement) observer?.observe(el)
    }
    return true
  }

  /** Stores the height of each mounted block and remembers the visible ones. */
  const measure = (visible: { top: number; bottom: number }) => {
    const parent = group(), start = origin()
    anchors = []
    for (const { firstIndex, lastIndex } of mountedRanges(view.state)) {
      let previous: { node: ProseMirrorNode; top: number } | null = null
      for (let index = firstIndex; index <= lastIndex; index++) {
        const el = elementAt(parent, index)
        if (!el) { previous = null; continue }
        const box = el.getBoundingClientRect(), node = parent.child(index)
        // The distance to the next block includes margins, the box does not.
        if (previous) heights.set(previous.node, box.top - previous.top)
        heights.set(node, box.height)
        previous = { node, top: box.top }
        if (anchors.length < 8 && box.bottom > visible.top && box.top < visible.bottom) {
          anchors.push({ id: node.attrs.id, index, el, y: box.top - start })
        }
      }
    }
  }

  /** The block at a viewport coordinate, from the real position of each run and each mounted range. */
  const locate = (y: number): { index: number; top: number } => {
    const parent = group()
    const parts = [
      ...spacers.map(({ el, first, last, sum }) => ({ first, last, sum, start: el, end: el })),
      ...mountedRanges(view.state).map(({ firstIndex: first, lastIndex: last }) =>
        ({ first, last, sum: -1, start: elementAt(parent, first), end: elementAt(parent, last) })),
    ].sort((a, b) => a.first - b.first)
    let found = { index: 0, top: 0 }
    for (const { first, last, sum, start, end } of parts) {
      if (!start || !end) continue
      const top = start.getBoundingClientRect().top, bottom = end.getBoundingClientRect().bottom
      if (sum < 0) {
        for (let index = first; index <= last; index++) {
          const box = elementAt(parent, index)?.getBoundingClientRect()
          if (!box) continue
          found = { index, top: box.top }
          if (box.bottom > y) return found
        }
        continue
      }
      if (bottom <= y) {
        found = { index: last, top: bottom }
        continue
      }
      // A run can be taller or shorter than its blocks after a correction, so spread the difference.
      const scale = sum > 0 ? (bottom - top) / sum : 1
      let edge = top
      for (let index = first; index <= last; index++) {
        found = { index, top: edge }
        edge += heightOf(parent.child(index)) * scale
        if (edge > y) return found
      }
    }
    return found
  }

  /** True when a hidden run is in the view or less than `margin` away from it. */
  const hiddenWithin = (visible: { top: number; bottom: number }, margin: number) => spacers.some(({ el }) => {
    const box = el.getBoundingClientRect()
    return box.bottom > visible.top - margin && box.top < visible.bottom + margin
  })

  /**
   * The viewport range to mount, or null while the mounted blocks still cover the view and half of it on each side
   * and new blocks did not make the range much longer.
   */
  const nextViewport = (visible: { top: number; bottom: number }): [number, number] | null => {
    const size = visible.bottom - visible.top
    const [first, last] = current()!.viewport
    placed ||= last - first
    if (!hiddenWithin(visible, size / 2) && last - first <= placed + GROW_BLOCKS) return null
    const reach = Math.max(MIN_OVERSCAN_PX, overscan * size)
    const next: [number, number] = [locate(visible.top - reach).index, locate(visible.bottom + reach).index]
    if (next[0] === first && next[1] === last) {
      placed = last - first
      return null
    }
    if (!anchors.length) {
      // A far jump shows only a spacer. Keep the block that belongs at the top of the view there.
      const { index, top } = locate(visible.top)
      anchors = [{ id: group().child(index).attrs.id, index, el: null, y: top - origin() }]
    }
    return next
  }

  const focusedPosition = (): number | null => {
    const active = (view.root as Document | ShadowRoot).activeElement
    if (!active || active === view.dom || !view.dom.contains(active)) return null
    let el: Element = active
    while (el.parentElement && el.parentElement !== groupEl) el = el.parentElement
    if (el.parentElement !== groupEl) return null
    const pos = view.posAtDOM(el, 0)
    return pos < 0 ? null : pos
  }
  const syncFocus = () => {
    const state = current()
    if (!state?.on || view.composing || !attach()) return
    const focus = focusedPosition()
    if (focus !== state.focus) view.dispatch(metaTransaction({ focus }))
  }

  const check = () => {
    frame = 0
    if (!current()?.on || current()!.all) return
    if (view.composing || composed) {
      // Not every composition ends with an event, so look again. One more wait lets ProseMirror read the word.
      composed = view.composing
      clearTimeout(compositionTimer)
      compositionTimer = setTimeout(schedule, COMPOSITION_READ_MS)
      return
    }
    if (!attach()) return
    if (groupEl!.clientWidth !== width) {
      width = groupEl!.clientWidth
      heights = new WeakMap()
      estimates = new WeakMap()
      for (const spacer of spacers) spacer.sum = -1
      sync()
    }
    syncFocus()
    const visible = band()
    if (!visible) return
    // One pass is normal. Blocks that are much shorter than their estimate need another one before the paint.
    for (let pass = 0; pass < 4; pass++) {
      measure(visible)
      const viewport = nextViewport(visible)
      if (!viewport) break
      if (edited && !hiddenWithin(visible, 0)) {
        // The frame of a key already pays for the edit. Nothing in the view is hidden, so the move can wait for the next one.
        edited = false
        schedule()
        return
      }
      placed = viewport[1] - viewport[0]
      view.dispatch(metaTransaction({ viewport }))
      if (destroyed || !current()?.on) return
      if (pass === 3) schedule()
    }
    edited = false
  }
  const schedule = () => {
    if (!frame && !destroyed && win && current()?.on) frame = win.requestAnimationFrame(check)
  }

  shared.enter = () => {
    // Runs while the old document is still on the page: every block is mounted and has its real height.
    if (!attach()) return null
    const visible = band()
    if (!visible) return null
    width = groupEl!.clientWidth
    heights = new WeakMap()
    estimates = new WeakMap()
    shownGroup = group()
    measure(visible)
    const [anchor] = anchors
    return anchor ? { id: anchor.id, index: anchor.index, focus: focusedPosition() } : null
  }
  const enter = shared.enter

  const observer = win?.ResizeObserver ? new win.ResizeObserver(() => {
    if (!current()?.on || current()!.all) return
    // This runs after layout and before paint. Changing a size here would start another round.
    hold(false)
    schedule()
  }) : null
  const onResize = () => {
    scroller = null
    schedule()
  }
  const onBeforePrint = () => {
    const state = current()
    if (state?.on && !state.all && !view.composing && blockCount(view.state.doc) <= printLimit) view.dispatch(metaTransaction({ all: true }))
  }
  const onAfterPrint = () => {
    if (current()?.all) view.dispatch(metaTransaction({ all: false }))
    schedule()
  }

  win?.addEventListener("scroll", schedule, { capture: true, passive: true })
  win?.addEventListener("resize", onResize)
  win?.addEventListener("beforeprint", onBeforePrint)
  win?.addEventListener("afterprint", onAfterPrint)
  view.dom.addEventListener("focusin", syncFocus)
  view.dom.addEventListener("focusout", schedule)
  sync()
  schedule()

  return {
    update(_view: EditorView, prevState: EditorState) {
      if (view.state.doc === prevState.doc && current() === windowState(prevState)) return
      edited ||= view.state.doc !== prevState.doc
      sync()
      schedule()
    },
    destroy() {
      destroyed = true
      if (shared.enter === enter) shared.enter = null
      if (frame) win?.cancelAnimationFrame(frame)
      clearTimeout(compositionTimer)
      observer?.disconnect()
      win?.removeEventListener("scroll", schedule, true)
      win?.removeEventListener("resize", onResize)
      win?.removeEventListener("beforeprint", onBeforePrint)
      win?.removeEventListener("afterprint", onAfterPrint)
      view.dom.removeEventListener("focusin", syncFocus)
      view.dom.removeEventListener("focusout", schedule)
    },
  }
}
