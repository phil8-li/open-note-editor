"use client";

// src/comments.tsx
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { getViewportRect } from "./floating-position.js";
import { NoteCommentCard } from "./comment-card.js";
import { commentPopover, layoutCommentCards } from "./comment-model.js";
import { createNoteComments } from "./comment-extension.js";
import { NoteCommentCard as NoteCommentCard2, noteCommentLabels } from "./comment-card.js";
import { commentParts, layoutCommentCards as layoutCommentCards2 } from "./comment-model.js";
import { jsx, jsxs } from "react/jsx-runtime";
var server = () => null;
function NoteComments({ controller, threads, margin, ...options }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, server);
  const view = controller.view;
  const root = useRef(null);
  const [created, setCreated] = useState(null);
  useLayoutEffect(() => () => controller.disconnect(), [controller]);
  const allow = !!options.capabilities.comment;
  function focusDraft() {
    const field = root.current?.querySelector(":scope > :not([data-thread]) textarea");
    if (!field?.value) return false;
    queueMicrotask(() => field.focus());
    return true;
  }
  const trackActive = useCallback((el) => {
    if (!el) return;
    return () => {
      if (el.contains(el.ownerDocument.activeElement) && controller.getSnapshot()?.active === el.dataset.thread) {
        controller.close();
      }
    };
  }, [controller]);
  useLayoutEffect(() => controller.connect(threads, allow, focusDraft), [controller, threads, allow, view]);
  useLayoutEffect(() => {
    if (!created) return;
    if (created.draft !== state?.draft?.id) setCreated(null);
    else if (state.anchors.has(created.thread) && controller.activate(created.thread)) setCreated(null);
  }, [created, state, controller]);
  const draft = state?.draft;
  useLayoutEffect(() => {
    const layer2 = root.current;
    if (!layer2 || !view) return;
    const win = view.dom.ownerDocument.defaultView;
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = win.requestAnimationFrame(position);
    };
    function position() {
      frame = 0;
      const current = controller.getSnapshot();
      if (!layer2 || !view || view.isDestroyed || !current) return;
      const viewport = getViewportRect();
      const wide = !!margin && margin.getBoundingClientRect().width >= 340;
      layer2.dataset.layout = wide ? "margin" : "popover";
      layer2.style.setProperty("--one-comment-width", viewport.width + "px");
      layer2.style.setProperty("--one-comment-height", viewport.height + "px");
      const origin = layer2.getBoundingClientRect();
      const cards = [];
      for (const el of layer2.children) {
        const id = el.dataset.thread;
        const location = id === void 0 ? current.draft : current.anchors.get(id);
        if (!location || !wide && !el.hasAttribute("data-open")) continue;
        const line = location.from < 0 ? view.dom.getBoundingClientRect() : view.coordsAtPos(location.from);
        const box = el.getBoundingClientRect();
        cards.push({ id: el.dataset.key, el, top: line.top - origin.top, height: box.height, line, width: box.width });
      }
      const active = cards.find((c) => c.el.hasAttribute("data-open"))?.id ?? null;
      const tops = wide && layoutCommentCards(cards, active);
      for (const card2 of cards) {
        const { top, left } = tops ? { top: tops.get(card2.id), left: 0 } : commentPopover({
          left: card2.line.left - viewport.left,
          top: card2.line.top - viewport.top,
          bottom: card2.line.bottom - viewport.top
        }, card2.width, card2.height, viewport.width, viewport.height);
        card2.el.style.top = (wide ? top : top + viewport.top) + "px";
        card2.el.style.left = (wide ? left : left + viewport.left) + "px";
      }
    }
    const observer = new ResizeObserver(schedule);
    observer.observe(view.dom);
    if (margin) observer.observe(margin);
    for (const child of layer2.children) observer.observe(child);
    const unsubscribe = controller.subscribe(schedule);
    win.visualViewport?.addEventListener("resize", schedule);
    win.visualViewport?.addEventListener("scroll", schedule);
    win.addEventListener("resize", schedule);
    win.addEventListener("scroll", schedule, true);
    schedule();
    return () => {
      observer.disconnect();
      unsubscribe();
      win.visualViewport?.removeEventListener("resize", schedule);
      win.visualViewport?.removeEventListener("scroll", schedule);
      win.removeEventListener("resize", schedule);
      win.removeEventListener("scroll", schedule, true);
      win.cancelAnimationFrame(frame);
    };
  }, [controller, view, margin, threads, draft?.id, !!state]);
  if (!state || !view) return null;
  function card(thread, composing = false) {
    const id = thread.id;
    const location = composing ? draft : state?.anchors.get(id);
    const active = composing || state?.active === id;
    const key = composing ? "draft-" + draft.id : "thread-" + id;
    return /* @__PURE__ */ jsx(
      "div",
      {
        ref: active && !composing ? trackActive : void 0,
        "data-key": key,
        "data-thread": composing ? void 0 : id,
        "data-open": active || void 0,
        children: /* @__PURE__ */ jsx(
          NoteCommentCard,
          {
            ...options,
            thread,
            composing,
            active,
            status: location?.status ?? "detached",
            onActivate: () => controller.activate(id),
            onCreated: (id2) => {
              if (draft) setCreated({ draft: draft.id, thread: id2 });
            },
            onClose: () => {
              const current = controller.getSnapshot();
              if (composing ? current?.draft?.id === draft?.id : current?.active === id) controller.close();
            }
          }
        )
      },
      key
    );
  }
  const layer = /* @__PURE__ */ jsxs("div", { ref: root, className: "one-comment-layer", children: [
    threads.map((thread) => card(thread)),
    draft && card({ id: "", range: draft.range, resolved: false, comments: [] }, true)
  ] });
  return margin ? createPortal(layer, margin) : layer;
}
export {
  NoteCommentCard2 as NoteCommentCard,
  NoteComments,
  commentParts,
  createNoteComments,
  layoutCommentCards2 as layoutCommentCards,
  noteCommentLabels
};
