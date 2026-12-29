"use client"

import { memo, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"
import { getViewportRect } from "./floating-position.ts"
import { NoteCommentCard, type NoteCommentLabels } from "./comment-card.tsx"
import type { NoteCommentsController } from "./comment-extension.ts"
import { commentPopover, layoutCommentCards, type NoteCommentThread, type NoteCommentOptions } from "./comment-model.ts"

export { createNoteComments, type NoteCommentsController } from "./comment-extension.ts"
export { NoteCommentCard, NoteCommentComposer, noteCommentLabels, type NoteCommentCardProps, type NoteCommentLabels } from "./comment-card.tsx"
export { commentParts, commentRange, layoutCommentCards } from "./comment-model.ts"
export type { NoteCommentDraftStore, NoteCommentDraft, NoteCommentEntry, NoteCommentOptions, NoteCommentPerson, NoteCommentRange, NoteCommentThread } from "./comment-model.ts"

export type NoteCommentsProps = NoteCommentOptions & {
  controller: NoteCommentsController
  threads: readonly NoteCommentThread[]
  margin?: HTMLElement | null
  /** The saved revision matching this document. Omit while edits are unsaved. */
  revision?: string
  labels?: Partial<NoteCommentLabels>
}

const server = () => null

const ThreadCard = memo(function ThreadCard({ controller, thread, ...props }: Omit<NoteCommentsProps, "threads"> & {
  thread: NoteCommentThread
  active: boolean
  status: "attached" | "changed" | "detached"
}) {
  return <NoteCommentCard {...props} thread={thread} onActivate={() => controller.activate(thread.id)}
    onClose={() => { if (controller.getSnapshot()?.active === thread.id) controller.close() }} />
})

/** Mount outside the editable DOM. A margin narrower than 340px switches to one fixed popover. */
export function NoteComments({ controller, threads, margin, revision, drafts = controller.drafts, ...options }: NoteCommentsProps) {
  // Absolute offsets change on most keystrokes. Cards only consume status and open state.
  const ui = useSyncExternalStore(controller.subscribe, () => controller.getSnapshot()?.ui ?? null, server)
  const state = ui && controller.getSnapshot()
  const view = controller.view
  const root = useRef<HTMLDivElement>(null)
  const [created, setCreated] = useState<{ draft: number; thread: string } | null>(null)
  useLayoutEffect(() => () => controller.disconnect(), [controller])
  const allow = !!options.capabilities.comment
  function focusDraft() {
    const field = root.current?.querySelector<HTMLTextAreaElement>(":scope > :not([data-thread]) textarea")
    if (!field?.value.trim()) return false
    // Let the controller restore the editor selection before moving focus.
    queueMicrotask(() => field.focus())
    return true
  }
  // React detaches the ref before removing a focused card. After removal the
  // browser has already moved focus to the body and ownership is lost.
  const trackActive = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    return () => {
      if (el.contains(el.ownerDocument.activeElement) && controller.getSnapshot()?.active === el.dataset.thread) {
        controller.close()
      }
    }
  }, [controller])
  useLayoutEffect(() => controller.connect(threads, allow, focusDraft, revision, drafts),
    [controller, threads, allow, view, revision, drafts])
  // Wait for both the cleared composer and the host's new thread.
  useLayoutEffect(() => {
    if (!created) return
    if (created.draft !== state?.draft?.id) setCreated(null)
    else if (state.anchors.has(created.thread) && controller.activate(created.thread)) setCreated(null)
  }, [created, state, controller])

  const draft = state?.draft ?? state?.parked
  useLayoutEffect(() => {
    const layer = root.current
    if (!layer || !view) return
    const win = view.dom.ownerDocument.defaultView!
    let frame = 0
    const cache = new Map<HTMLElement, { top: number; height: number; width: number; line: { top: number; left: number; bottom: number } }>()
    const edited = new Set<string>()
    const request = () => { if (!frame) frame = win.requestAnimationFrame(position) }
    const schedule = () => { cache.clear(); request() }
    function position() {
      frame = 0
      const current = controller.getSnapshot()
      if (!layer || !view || view.isDestroyed || !current) return
      const viewport = getViewportRect()
      const wide = !!margin && margin.getBoundingClientRect().width >= 340
      layer.dataset.layout = wide ? "margin" : "popover"
      layer.style.setProperty("--one-comment-width", viewport.width + "px")
      layer.style.setProperty("--one-comment-height", viewport.height + "px")
      const origin = layer.getBoundingClientRect()
      const cards = []
      for (const el of layer.children as HTMLCollectionOf<HTMLElement>) {
        const id = el.dataset.thread
        const location = id === undefined ? current.draft ?? current.parked : current.anchors.get(id)
        if (!location || (!wide && !el.hasAttribute("data-open"))) continue
        let metrics = cache.get(el)
        if (!metrics || !wide || location.range?.version === 1 && edited.has(location.moved?.[0] ?? location.range.start.blockId)) {
          const line = location.from < 0 ? view.dom.getBoundingClientRect() : view.coordsAtPos(location.from)
          const box = el.getBoundingClientRect()
          metrics = { top: line.top - origin.top, height: box.height, line, width: box.width }
          cache.set(el, metrics)
        }
        cards.push({ id: el.dataset.key!, el, ...metrics })
      }
      edited.clear()
      const active = cards.find(c => c.el.hasAttribute("data-open"))?.id ?? null
      const tops = wide && layoutCommentCards(cards, active)
      for (const card of cards) {
        const { top, left } = tops ? { top: tops.get(card.id)!, left: 0 }
          : commentPopover({
            left: card.line.left - viewport.left, top: card.line.top - viewport.top,
            bottom: card.line.bottom - viewport.top,
          }, card.width, card.height, viewport.width, viewport.height)
        card.el.style.top = (wide ? top : top + viewport.top) + "px"
        card.el.style.left = (wide ? left : left + viewport.left) + "px"
      }
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(view.dom)
    if (margin) observer.observe(margin)
    for (const child of layer.children) observer.observe(child)
    const unsubscribe = controller.subscribe(() => {
      const current = controller.getSnapshot()
      if (!current?.edited || current.ui !== ui) return schedule()
      for (const id of current.edited) edited.add(id)
      request()
    })
    const scroll = () => { if (layer.dataset.layout !== "margin") schedule() }
    win.visualViewport?.addEventListener("resize", schedule)
    win.visualViewport?.addEventListener("scroll", scroll)
    win.addEventListener("resize", schedule)
    win.addEventListener("scroll", scroll, true)
    schedule()
    return () => {
      observer.disconnect()
      unsubscribe()
      win.visualViewport?.removeEventListener("resize", schedule)
      win.visualViewport?.removeEventListener("scroll", scroll)
      win.removeEventListener("resize", schedule)
      win.removeEventListener("scroll", scroll, true)
      win.cancelAnimationFrame(frame)
    }
  }, [controller, view, margin, threads, draft?.id, ui])

  if (!state || !view) return null
  const layer = <div ref={root} className="one-comment-layer">
    {threads.map(thread => {
      const active = state.active === thread.id
      return <div key={thread.id} ref={active ? trackActive : undefined}
        data-key={"thread-" + thread.id} data-thread={thread.id} data-open={active || undefined}>
        <ThreadCard {...options} controller={controller} drafts={drafts} thread={thread} active={active}
          status={state.anchors.get(thread.id)?.status ?? "detached"} />
      </div>
    })}
    {draft && <div key={draft.id} data-key={"draft-" + draft.id} data-open={!!state.draft || undefined}>
      <NoteCommentCard {...options} drafts={drafts} composing active={!!state.draft} status={draft.status}
        thread={{ id: "", range: draft.range, resolved: false, comments: [] }}
        getRange={controller.draftRange} onActivate={controller.resumeDraft}
        onDiscard={() => controller.discard(draft.id)} onCreated={id => setCreated({ draft: draft.id, thread: id })}
        onClose={() => { if (controller.getSnapshot()?.draft?.id === draft.id) controller.close() }} />
    </div>}
  </div>
  return margin ? createPortal(layer, margin) : layer
}
