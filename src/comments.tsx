"use client"

import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"
import { getViewportRect } from "./floating-position.ts"
import { NoteCommentCard, type NoteCommentLabels } from "./comment-card.tsx"
import type { NoteCommentsController } from "./comment-extension.ts"
import { commentPopover, layoutCommentCards, type NoteCommentThread, type NoteCommentOptions } from "./comment-model.ts"

export { createNoteComments, type NoteCommentsController } from "./comment-extension.ts"
export { NoteCommentCard, noteCommentLabels, type NoteCommentCardProps, type NoteCommentLabels } from "./comment-card.tsx"
export { commentParts, layoutCommentCards } from "./comment-model.ts"
export type { NoteCommentDraft, NoteCommentEntry, NoteCommentOptions, NoteCommentPerson, NoteCommentRange, NoteCommentThread } from "./comment-model.ts"

export type NoteCommentsProps = NoteCommentOptions & {
  controller: NoteCommentsController
  threads: readonly NoteCommentThread[]
  margin?: HTMLElement | null
  labels?: Partial<NoteCommentLabels>
}

const server = () => null

/** Mount outside the editable DOM. A margin narrower than 340px switches to one fixed popover. */
export function NoteComments({ controller, threads, margin, ...options }: NoteCommentsProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, server)
  const view = controller.view
  const root = useRef<HTMLDivElement>(null)
  const [created, setCreated] = useState<{ draft: number; thread: string } | null>(null)
  useLayoutEffect(() => () => controller.disconnect(), [controller])
  const allow = !!options.capabilities.comment
  function focusDraft() {
    const field = root.current?.querySelector<HTMLTextAreaElement>(":scope > :not([data-thread]) textarea")
    if (!field?.value) return false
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
  useLayoutEffect(() => controller.connect(threads, allow, focusDraft), [controller, threads, allow, view])
  // Wait for both the cleared composer and the host's new thread.
  useLayoutEffect(() => {
    if (!created) return
    if (created.draft !== state?.draft?.id) setCreated(null)
    else if (state.anchors.has(created.thread) && controller.activate(created.thread)) setCreated(null)
  }, [created, state, controller])

  const draft = state?.draft
  useLayoutEffect(() => {
    const layer = root.current
    if (!layer || !view) return
    const win = view.dom.ownerDocument.defaultView!
    let frame = 0
    const schedule = () => { if (!frame) frame = win.requestAnimationFrame(position) }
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
        const location = id === undefined ? current.draft : current.anchors.get(id)
        if (!location || (!wide && !el.hasAttribute("data-open"))) continue
        const line = location.from < 0 ? view.dom.getBoundingClientRect() : view.coordsAtPos(location.from)
        const box = el.getBoundingClientRect()
        cards.push({ id: el.dataset.key!, el, top: line.top - origin.top, height: box.height, line, width: box.width })
      }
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
    const unsubscribe = controller.subscribe(schedule)
    win.visualViewport?.addEventListener("resize", schedule)
    win.visualViewport?.addEventListener("scroll", schedule)
    win.addEventListener("resize", schedule)
    win.addEventListener("scroll", schedule, true)
    schedule()
    return () => {
      observer.disconnect()
      unsubscribe()
      win.visualViewport?.removeEventListener("resize", schedule)
      win.visualViewport?.removeEventListener("scroll", schedule)
      win.removeEventListener("resize", schedule)
      win.removeEventListener("scroll", schedule, true)
      win.cancelAnimationFrame(frame)
    }
  }, [controller, view, margin, threads, draft?.id, !!state])

  if (!state || !view) return null
  function card(thread: NoteCommentThread, composing = false) {
    const id = thread.id
    const location = composing ? draft : state?.anchors.get(id)
    const active = composing || state?.active === id
    const key = composing ? "draft-" + draft!.id : "thread-" + id
    return <div key={key} ref={active && !composing ? trackActive : undefined}
      data-key={key} data-thread={composing ? undefined : id} data-open={active || undefined}>
      <NoteCommentCard {...options} thread={thread} composing={composing} active={active}
        status={location?.status ?? "detached"} onActivate={() => controller.activate(id)}
        onCreated={id => { if (draft) setCreated({ draft: draft.id, thread: id }) }}
        onClose={() => {
          const current = controller.getSnapshot()
          if (composing ? current?.draft?.id === draft?.id : current?.active === id) controller.close()
        }} />
    </div>
  }
  const layer = <div ref={root} className="one-comment-layer">
    {threads.map(thread => card(thread))}
    {draft && card({ id: "", range: draft.range, resolved: false, comments: [] }, true)}
  </div>
  return margin ? createPortal(layer, margin) : layer
}
