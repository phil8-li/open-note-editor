"use client";

// src/comments.tsx
import { memo, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { getViewportRect } from "./floating-position.js";
import { NoteCommentCard } from "./comment-card.js";
import { commentPopover, layoutCommentCards } from "./comment-model.js";
import { createNoteComments } from "./comment-extension.js";
import { NoteCommentCard as NoteCommentCard2, NoteCommentComposer, noteCommentLabels } from "./comment-card.js";
import { commentParts, commentRange, layoutCommentCards as layoutCommentCards2 } from "./comment-model.js";
import { jsx, jsxs } from "react/jsx-runtime";
var server = () => null;
var ThreadCard = memo(function ThreadCard2({ controller, thread, ...props }) {
  return /* @__PURE__ */ jsx(
    NoteCommentCard,
    {
      ...props,
      thread,
      onActivate: () => controller.activate(thread.id),
      onClose: () => {
        if (controller.getSnapshot()?.active === thread.id) controller.close();
      }
    }
  );
});
function NoteComments({ controller, threads, margin, revision, drafts = controller.drafts, ...options }) {
  const ui = useSyncExternalStore(controller.subscribe, () => controller.getSnapshot()?.ui ?? null, server);
  const state = ui && controller.getSnapshot();
  const view = controller.view;
  const root = useRef(null);
  const [created, setCreated] = useState(null);
  useLayoutEffect(() => () => controller.disconnect(), [controller]);
  const allow = !!options.capabilities.comment;
  function focusDraft() {
    const field = root.current?.querySelector(":scope > :not([data-thread]) textarea");
    if (!field?.value.trim()) return false;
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
  useLayoutEffect(
    () => controller.connect(threads, allow, focusDraft, revision, drafts),
    [controller, threads, allow, view, revision, drafts]
  );
  useLayoutEffect(() => {
    if (!created) return;
    if (created.draft !== state?.draft?.id) setCreated(null);
    else if (state.anchors.has(created.thread) && controller.activate(created.thread)) setCreated(null);
  }, [created, state, controller]);
  const draft = state?.draft ?? state?.parked;
  useLayoutEffect(() => {
    const layer2 = root.current;
    if (!layer2 || !view) return;
    const win = view.dom.ownerDocument.defaultView;
    let frame = 0;
    const cache = /* @__PURE__ */ new Map();
    const edited = /* @__PURE__ */ new Set();
    const request = () => {
      if (!frame) frame = win.requestAnimationFrame(position);
    };
    const schedule = () => {
      cache.clear();
      request();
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
        const location = id === void 0 ? current.draft ?? current.parked : current.anchors.get(id);
        if (!location || !wide && !el.hasAttribute("data-open")) continue;
        let metrics = cache.get(el);
        if (!metrics || !wide || location.range?.version === 1 && edited.has(location.moved?.[0] ?? location.range.start.blockId)) {
          const line = location.from < 0 ? view.dom.getBoundingClientRect() : view.coordsAtPos(location.from);
          const box = el.getBoundingClientRect();
          metrics = { top: line.top - origin.top, height: box.height, line, width: box.width };
          cache.set(el, metrics);
        }
        cards.push({ id: el.dataset.key, el, ...metrics });
      }
      edited.clear();
      const active = cards.find((c) => c.el.hasAttribute("data-open"))?.id ?? null;
      const tops = wide && layoutCommentCards(cards, active);
      for (const card of cards) {
        const { top, left } = tops ? { top: tops.get(card.id), left: 0 } : commentPopover({
          left: card.line.left - viewport.left,
          top: card.line.top - viewport.top,
          bottom: card.line.bottom - viewport.top
        }, card.width, card.height, viewport.width, viewport.height);
        card.el.style.top = (wide ? top : top + viewport.top) + "px";
        card.el.style.left = (wide ? left : left + viewport.left) + "px";
      }
    }
    const observer = new ResizeObserver(schedule);
    observer.observe(view.dom);
    if (margin) observer.observe(margin);
    for (const child of layer2.children) observer.observe(child);
    const unsubscribe = controller.subscribe(() => {
      const current = controller.getSnapshot();
      if (!current?.edited || current.ui !== ui) return schedule();
      for (const id of current.edited) edited.add(id);
      request();
    });
    const scroll = () => {
      if (layer2.dataset.layout !== "margin") schedule();
    };
    win.visualViewport?.addEventListener("resize", schedule);
    win.visualViewport?.addEventListener("scroll", scroll);
    win.addEventListener("resize", schedule);
    win.addEventListener("scroll", scroll, true);
    schedule();
    return () => {
      observer.disconnect();
      unsubscribe();
      win.visualViewport?.removeEventListener("resize", schedule);
      win.visualViewport?.removeEventListener("scroll", scroll);
      win.removeEventListener("resize", schedule);
      win.removeEventListener("scroll", scroll, true);
      win.cancelAnimationFrame(frame);
    };
  }, [controller, view, margin, threads, draft?.id, ui]);
  if (!state || !view) return null;
  const layer = /* @__PURE__ */ jsxs("div", { ref: root, className: "one-comment-layer", children: [
    threads.map((thread) => {
      const active = state.active === thread.id;
      return /* @__PURE__ */ jsx(
        "div",
        {
          ref: active ? trackActive : void 0,
          "data-key": "thread-" + thread.id,
          "data-thread": thread.id,
          "data-open": active || void 0,
          children: /* @__PURE__ */ jsx(
            ThreadCard,
            {
              ...options,
              controller,
              drafts,
              thread,
              active,
              status: state.anchors.get(thread.id)?.status ?? "detached"
            }
          )
        },
        thread.id
      );
    }),
    draft && /* @__PURE__ */ jsx("div", { "data-key": "draft-" + draft.id, "data-open": !!state.draft || void 0, children: /* @__PURE__ */ jsx(
      NoteCommentCard,
      {
        ...options,
        drafts,
        composing: true,
        active: !!state.draft,
        status: draft.status,
        thread: { id: "", range: draft.range, resolved: false, comments: [] },
        getRange: controller.draftRange,
        onActivate: controller.resumeDraft,
        onDiscard: () => controller.discard(draft.id),
        onCreated: (id) => setCreated({ draft: draft.id, thread: id }),
        onClose: () => {
          if (controller.getSnapshot()?.draft?.id === draft.id) controller.close();
        }
      }
    ) }, draft.id)
  ] });
  return margin ? createPortal(layer, margin) : layer;
}
export {
  NoteCommentCard2 as NoteCommentCard,
  NoteCommentComposer,
  NoteComments,
  commentParts,
  commentRange,
  createNoteComments,
  layoutCommentCards2 as layoutCommentCards,
  noteCommentLabels
};
