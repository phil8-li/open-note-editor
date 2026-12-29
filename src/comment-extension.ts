import { createExtension } from "@blocknote/core"
import { Plugin, PluginKey, TextSelection, type SelectionBookmark } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import { isCommentShortcut } from "./selection-commands.ts"
import {
  commentLookup, commentRange, innermostComment, locateComment, mapComment,
  type LocatedComment, type NoteCommentRange, type NoteCommentThread,
} from "./comment-model.ts"

type Tracked = LocatedComment & { source: NoteCommentRange | null; resolved: boolean }
type Creation = LocatedComment & { id: number }
type Snapshot = {
  anchors: Map<string, Tracked>
  active: string | null
  draft: Creation | null
  bookmark?: SelectionBookmark
  decorations: DecorationSet
}
type Action = { reset: true } | { threads: readonly NoteCommentThread[] } | { open: string | Creation | null }

const empty = (): Snapshot => ({ anchors: new Map(), active: null, draft: null, decorations: DecorationSet.empty })
const equalRange = (a: NoteCommentRange | null, b: NoteCommentRange | null) => a === b || !!a && !!b &&
  a.quote === b.quote && a.start.blockId === b.start.blockId && a.start.offset === b.start.offset &&
  a.end.blockId === b.end.blockId && a.end.offset === b.end.offset

/** One controller per editor. Pass its extension at mount and call start() from a selection action. */
export function createNoteComments() {
  const key = new PluginKey<Snapshot>("one-comments")
  let view: EditorView | null = null
  let canComment = false
  let nextId = 0
  let resumeDraft: (() => boolean) | undefined
  let reset = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: readonly NoteCommentThread[] | undefined
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach(fn => fn())
  const read = () => view && key.getState(view.state)
  function send(action: Action, restore = false) {
    if (!view || view.isDestroyed || view.composing) return false
    const tr = view.state.tr.setMeta(key, action).setMeta("addToHistory", false)
    const bookmark = read()?.bookmark
    if (restore && bookmark) tr.setSelection(bookmark.resolve(tr.doc))
    view.dispatch(tr)
    if (restore) {
      if (!view.editable) {
        const dom = view.dom
        const temporary = !dom.hasAttribute("tabindex")
        if (temporary) dom.tabIndex = -1
        dom.focus({ preventScroll: true })
        const { anchor, head } = view.state.selection
        const a = view.domAtPos(anchor), b = view.domAtPos(head)
        dom.ownerDocument.getSelection()?.setBaseAndExtent(a.node, a.offset, b.node, b.offset)
        if (temporary) dom.removeAttribute("tabindex")
      }
      view.focus()
    }
    return true
  }
  function openAt(pos: number) {
    const state = read()
    if (!state) return false
    const visible = new Map([...state.anchors].filter(([id, a]) =>
      a.status === "attached" && (!a.resolved || state.active === id)))
    const id = innermostComment(visible, pos)
    return id !== null && send({ open: id })
  }
  function resume() {
    const state = read()
    if (!view || view.composing || reset || !state?.draft || !resumeDraft?.()) return false
    const selection = state.bookmark?.resolve(view.state.doc)
    if (selection && !selection.eq(view.state.selection)) {
      view.dispatch(view.state.tr.setSelection(selection).setMeta("addToHistory", false))
    }
    return true
  }
  function start() {
    if (!view || view.composing || reset) return false
    if (resume()) return true
    const { selection: { from, to }, doc } = view.state
    if (from === to) return openAt(from)
    const range = canComment && commentRange(doc, from, to)
    return !!range && send({ open: { id: ++nextId, status: "attached", range, from, to } })
  }
  const activate = (id: string) => !!view && !view.composing && !reset && !!read()?.anchors.has(id) &&
    (resume() || send({ open: id }))
  const close = () => send({ open: null }, true)

  const plugin = new Plugin<Snapshot>({
    key,
    state: {
      init: empty,
      apply(tr, prev) {
        const action: Action | undefined = tr.getMeta(key)
        if (!action && (!tr.docChanged || (!prev.anchors.size && !prev.draft))) return prev
        if (action && "reset" in action) return empty()
        let { anchors, active, draft, bookmark } = prev
        const lookup = commentLookup(tr.doc)
        if (tr.docChanged) {
          anchors = new Map(Array.from(anchors, ([id, old]) => [id, { ...old, ...mapComment(old, tr, lookup) }]))
          if (draft) draft = { id: draft.id, ...mapComment(draft, tr, lookup) }
          bookmark = bookmark?.map(tr.mapping)
          // The default text bookmark includes typing at the right edge. The
          // comment excludes it, so keep the same direction on the live range.
          if (draft?.status === "attached" && bookmark) {
            const { anchor, head } = bookmark.resolve(tr.doc)
            bookmark = (anchor > head ? TextSelection.create(tr.doc, draft.to, draft.from)
              : TextSelection.create(tr.doc, draft.from, draft.to)).getBookmark()
          }
        }
        if (action && "threads" in action) {
          anchors = new Map(action.threads.map(({ id, range, resolved }) => {
            const old = anchors.get(id)
            const location = old && equalRange(range, old.source) ? old : locateComment(tr.doc, range, lookup)
            return [id, { ...location, source: range, resolved }]
          }))
          if (active !== null && !anchors.has(active)) { active = null; bookmark = undefined }
        }
        if (action && "open" in action) {
          bookmark = action.open === null ? undefined : tr.selection.getBookmark()
          active = typeof action.open === "string" ? action.open : null
          draft = typeof action.open === "string" ? null : action.open
        }
        const marks: Decoration[] = []
        function highlight({ status, from, to }: LocatedComment, selected: boolean) {
          if (status === "attached") marks.push(Decoration.inline(from, to, {
            class: selected ? "one-comment-highlight is-active" : "one-comment-highlight",
          }))
        }
        for (const [id, item] of anchors) if (!item.resolved || active === id) highlight(item, active === id)
        if (draft) highlight(draft, true)
        return { anchors, active, draft, bookmark, decorations: DecorationSet.create(tr.doc, marks) }
      },
    },
    props: {
      decorations: state => key.getState(state)?.decorations,
      handleClick(editor, pos, event) {
        const span = (event.target as Element).closest(".one-comment-highlight")
        const state = read()
        if (!span || !state || event.shiftKey) return false
        // A click in the last half of a glyph can land on its exclusive end.
        const inside = Math.min(pos, editor.posAtDOM(span, span.childNodes.length) - 1)
        return resume() || openAt(inside)
      },
      // Read-only views also receive DOM events, but skip editing key handlers.
      handleDOMEvents: {
        keydown(_, event) {
          if (event.keyCode === 229 || !isCommentShortcut(event) || !start()) return false
          event.preventDefault()
          return true
        },
      },
      handleKeyDown(_, event) {
        const state = read()
        return event.key === "Escape" && !event.isComposing && event.keyCode !== 229 && !!state?.bookmark && close()
      },
    },
    view(editor) {
      view = editor
      notify()
      return {
        update(_, previous) { if (read() !== key.getState(previous)) notify() },
        destroy() {
          if (view !== editor) return
          clearTimeout(timer)
          reset = false
          pending = undefined
          view = null
          notify()
        },
      }
    },
  })
  // A composition can end without a DOM event. Coalesce host refreshes but
  // always reset the old note before installing the next one.
  function sync() {
    clearTimeout(timer)
    if (!view || view.isDestroyed) return
    if (view.composing) {
      timer = setTimeout(sync, 40)
      return
    }
    if (reset) {
      reset = false
      send({ reset: true })
    }
    const threads = pending, anchors = read()?.anchors
    pending = undefined
    if (!threads || !anchors) return
    if (anchors.size === threads.length && threads.every(t => {
      const old = anchors.get(t.id)
      return old && old.resolved === t.resolved && equalRange(old.source, t.range)
    })) return
    send({ threads })
  }
  return {
    extension: createExtension({ key: "one-comments", prosemirrorPlugins: [plugin] }),
    start, activate, close,
    getSnapshot: () => reset ? null : read(),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    get view() { return view },
    disconnect() {
      canComment = false
      resumeDraft = pending = undefined
      reset = !!view
      sync()
      if (reset) notify()
    },
    connect(threads: readonly NoteCommentThread[], allowed: boolean, focusDraft?: () => boolean) {
      canComment = allowed
      resumeDraft = focusDraft
      pending = threads
      sync()
      return () => { pending = undefined }
    },
  }
}

export type NoteCommentsController = ReturnType<typeof createNoteComments>
