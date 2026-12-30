import type { Node } from "@tiptap/pm/model"
import { createExtension } from "@blocknote/core"
import { Plugin, PluginKey, TextSelection, type SelectionBookmark } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import { isCommentShortcut } from "./selection-commands.ts"
import {
  commentChanges, commentLookup, commentRange, equalRange, innermostComment, locateComment, mapComment,
  type StoredDraft, type NoteCommentDraftStore, type LocatedComment, type NoteCommentRange, type NoteCommentThread,
} from "./comment-model.ts"

type Tracked = LocatedComment & { resolved: boolean; stored: NoteCommentRange | null }
type Creation = LocatedComment & { id: number; backward?: boolean }
type Snapshot = {
  anchors: Map<string, Tracked>
  active: string | null
  draft: Creation | null
  parked: Creation | null
  ui: object
  edited?: Set<string>
  bookmark?: SelectionBookmark
  decorations: DecorationSet
}
type Action = { reset: true } | { discard: true } | { open: string | Creation | null } | Pick<Snapshot, "anchors" | "draft" | "parked">

const empty = (): Snapshot => ({ anchors: new Map(), active: null, draft: null, parked: null, ui: {}, decorations: DecorationSet.empty })

/** Install one controller per editor and call savedRanges(doc) with each snapshot. */
export function createNoteComments() {
  const key = new PluginKey<Snapshot>("one-comments")
  let view: EditorView | null = null
  let canComment = false
  let nextId = 0
  let revision: string | undefined
  // An acknowledgement of the last snapshot can arrive after a later edit.
  const proposed = new Map<string, NoteCommentRange>()
  const local = new Map<string, StoredDraft>()
  const drafts: NoteCommentDraftStore = {
    get: id => local.get(id),
    set(id, value) { if (value) local.set(id, value); else local.delete(id) },
  }
  let store = drafts
  let resumeDraft: (() => boolean) | undefined
  let reset = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: { threads: readonly NoteCommentThread[]; revision?: string } | undefined
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach(fn => fn())
  const read = () => view && key.getState(view.state)
  function send(action: Action, restore = false) {
    if (!view || view.isDestroyed || view.composing) return false
    const tr = view.state.tr.setMeta(key, action).setMeta("addToHistory", false)
    if ("open" in action && read()?.draft && store.get("new")) saveDraftRange()
    const bookmark = read()?.bookmark
    if (restore && bookmark) tr.setSelection(bookmark.resolve(tr.doc))
    const parked = read()?.parked
    if (parked?.status === "attached" && "open" in action && action.open === parked) {
      tr.setSelection(parked.backward ? TextSelection.create(tr.doc, parked.to, parked.from)
        : TextSelection.create(tr.doc, parked.from, parked.to))
    }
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
    if (reopenDraft()) return true
    const range = canComment && commentRange(doc, from, to)
    if (!range) return false
    return send({ open: { id: ++nextId, ...locateComment(doc, range), backward: view.state.selection.anchor === to } })
  }
  function reopenDraft() {
    const parked = read()?.parked
    return !!parked && canComment && !reset && send({ open: parked })
  }
  const activate = (id: string) => !!view && !view.composing && !reset && !!read()?.anchors.has(id) &&
    ((!store.get("new") && resume()) || send({ open: id }))
  const close = () => send({ open: null }, true)

  const liveRange = (item?: LocatedComment | null) => view && item?.status === "attached"
    ? commentRange(view.state.doc, item.from, item.to) : null
  function updateRange(item: LocatedComment, stored: NoteCommentRange | null) {
    if (item.status === "detached" && item.remembered && stored && !stored.detached) return { ...stored, detached: true as const }
    const range = liveRange(item)
    if (range && !equalRange(range, stored)) return range
  }
  function saveDraftRange() {
    const item = read()?.draft ?? read()?.parked, saved = store.get("new")
    const range = saved && item && updateRange(item, saved.range ?? null)
    if (saved && range) store.set("new", { ...saved, range })
  }
  /** Save alongside this exact editor snapshot. Stale documents yield no updates. */
  function savedRanges(doc: Node) {
    const state = read(), changes: { id: string; range: NoteCommentRange }[] = []
    if (reset || !state || view?.state.doc !== doc) return changes
    proposed.clear()
    for (const [id, item] of state.anchors) {
      const range = updateRange(item, item.stored)
      if (range) {
        proposed.set(id, range)
        changes.push({ id, range })
      }
    }
    saveDraftRange()
    return changes
  }
  function discard(id: number) {
    const state = read()
    if (state?.draft?.id !== id && state?.parked?.id !== id) return
    store.set("new", undefined)
    if (state.draft) close()
    else send({ discard: true })
  }

  const plugin = new Plugin<Snapshot>({
    key,
    state: {
      init: empty,
      apply(tr, prev) {
        const action: Action | undefined = tr.getMeta(key)
        if (!action && (!tr.docChanged || (!prev.anchors.size && !prev.draft && !prev.parked))) return prev
        if (action && "reset" in action) return empty()
        let { anchors, active, draft, parked, bookmark, decorations, ui } = prev
        const marks: Decoration[] = []
        function highlight({ status, from, to }: LocatedComment, selected: boolean, id?: string) {
          if (status === "attached") marks.push(Decoration.inline(from, to, {
            class: selected ? "one-comment-highlight is-active" : "one-comment-highlight",
          }, { id }))
        }
        if (tr.docChanged) {
          const change = commentChanges(tr)
          const repair = new Set<string | undefined>()
          decorations = decorations.map(tr.mapping, tr.doc, { onRemove: spec => repair.add(spec.id) })
          function map(old: Tracked | Creation, id?: string) {
            let next = mapComment(old, tr, change)
            // The host may deliver the new ranges before replacing the document.
            if (change.replaced && "stored" in old && old.status === "attached" &&
                next.status !== "attached" && !equalRange(old.stored, old.range)) {
              const incoming = locateComment(tr.doc, old.stored, change.lookup)
              if (incoming.status === "attached") next = incoming
            }
            if (next.status !== old.status) {
              ui = {}
              repair.add(id)
            } else if (change.identities.size && next.status === "attached" &&
                (tr.mapping.map(old.from, 1) !== next.from || tr.mapping.map(old.to, -1) !== next.to)) {
              // A replaced end block shortens the mapped decoration although the comment stays.
              repair.add(id)
            }
            return next
          }
          anchors = new Map()
          for (const [id, old] of prev.anchors) {
            const next = map(old, id)
            anchors.set(id, next === old ? old : { ...next, resolved: old.resolved, stored: old.stored })
          }
          if (draft) draft = { ...map(draft), id: draft.id, backward: draft.backward }
          if (parked) parked = { ...map(parked), id: parked.id, backward: parked.backward }
          if (repair.size) {
            decorations = decorations.remove(decorations.find(undefined, undefined, spec => repair.has(spec.id)))
            for (const id of repair) {
              const item = id === undefined ? draft : anchors.get(id)
              if (item && (!("resolved" in item) || !item.resolved || active === id)) highlight(item, id === undefined || active === id, id)
            }
            decorations = decorations.add(tr.doc, marks)
          }
          bookmark = bookmark?.map(tr.mapping)
          if (draft?.status === "attached" && bookmark) {
            const { anchor, head } = bookmark.resolve(tr.doc)
            bookmark = (anchor > head ? TextSelection.create(tr.doc, draft.to, draft.from)
              : TextSelection.create(tr.doc, draft.from, draft.to)).getBookmark()
          }
          return { anchors, active, draft, parked, bookmark, decorations, ui,
            edited: change.identities.size ? undefined : new Set(change.edited.keys()) }
        }
        if (action && "anchors" in action) {
          ({ anchors, draft, parked } = action)
          if (active !== null && !anchors.has(active)) { active = null; bookmark = undefined }
        }
        if (action && "open" in action) {
          bookmark = action.open === null ? undefined : tr.selection.getBookmark()
          active = typeof action.open === "string" ? action.open : null
          if (draft && store.get("new")?.body.trim()) parked = draft
          draft = typeof action.open === "string" ? null : action.open
          if (draft) parked = null
        }
        if (action && "discard" in action) parked = null
        for (const [id, item] of anchors) if (!item.resolved || active === id) highlight(item, active === id, id)
        if (draft) highlight(draft, true)
        return { anchors, active, draft, parked, bookmark, ui: {}, decorations: DecorationSet.create(tr.doc, marks) }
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
        return openAt(inside)
      },
      // Read-only views also receive DOM events, but skip editing key handlers.
      handleDOMEvents: {
        keydown(_, event) {
          if (event.keyCode === 229 || !isCommentShortcut(event) || !start()) return false
          event.preventDefault()
          return true
        },
        // ProseMirror skips this event once the view is read-only and stays in
        // composition, which would block every action here. Stored marks end it.
        compositionend(editor) {
          const { tr, storedMarks, selection } = editor.state
          if (!editor.editable && editor.composing) editor.dispatch(tr.setStoredMarks(storedMarks ?? selection.$from.marks()))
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
          saveDraftRange()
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
    if (view.composing) { timer = setTimeout(sync, 40); return }
    if (reset) {
      reset = false
      send({ reset: true })
    }
    const state = read()
    if (!pending || !state) return
    const { threads, revision: next } = pending, { doc } = view.state, lookup = commentLookup(doc)
    pending = undefined
    const unlocated = (old: LocatedComment) => old.status !== "attached" && !old.remembered
    let { draft, parked } = state
    const current = draft ?? parked, saved = store.get("new")?.range
    if (saved && (!current || unlocated(current) && (revision !== next || !equalRange(current.range, saved)))) {
      const item = { ...current, ...locateComment(doc, saved, lookup), id: current?.id ?? ++nextId }
      if (draft) draft = item
      else parked = item
    }
    let changed = draft !== state.draft || parked !== state.parked || threads.length !== state.anchors.size
    const anchors = new Map<string, Tracked>()
    for (const { id, range, resolved } of threads) {
      const old = state.anchors.get(id)
      const same = old && equalRange(old.stored, range) && (revision === next || !unlocated(old))
      if (same && old.resolved === resolved) { anchors.set(id, old); continue }
      changed = true
      const acknowledged = range && equalRange(proposed.get(id) ?? null, range)
      if (acknowledged) proposed.delete(id)
      const keep = same || old?.status === "attached" || old?.status === "detached" && range?.detached ||
        old?.remembered && acknowledged
      anchors.set(id, { ...(keep ? old : locateComment(doc, range, lookup)), resolved, stored: range })
    }
    revision = next
    if (changed) send({ anchors, draft, parked })
  }
  return {
    extension: createExtension({ key: "one-comments", prosemirrorPlugins: [plugin] }),
    start, activate, close, discard, drafts, draftRange: () => liveRange(read()?.draft), savedRanges,
    resumeDraft: reopenDraft,
    getSnapshot: () => reset ? null : read(),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    get view() { return view },
    disconnect() {
      saveDraftRange()
      proposed.clear()
      canComment = false
      resumeDraft = pending = undefined
      reset = !!view
      sync()
      if (reset) notify()
    },
    connect(threads: readonly NoteCommentThread[], allowed: boolean, focusDraft?: () => boolean,
      savedRevision?: string, draftStore: NoteCommentDraftStore = drafts) {
      store = draftStore
      canComment = allowed
      resumeDraft = focusDraft
      pending = { threads, revision: savedRevision }
      sync()
      return () => { pending = undefined }
    },
  }
}

export type NoteCommentsController = ReturnType<typeof createNoteComments>
