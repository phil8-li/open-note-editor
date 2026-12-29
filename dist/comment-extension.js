// src/comment-extension.ts
import { createExtension } from "@blocknote/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { isCommentShortcut } from "./selection-commands.js";
import {
  commentLookup,
  commentRange,
  innermostComment,
  locateComment,
  mapComment
} from "./comment-model.js";
var empty = () => ({ anchors: /* @__PURE__ */ new Map(), active: null, draft: null, decorations: DecorationSet.empty });
var equalRange = (a, b) => a === b || !!a && !!b && a.quote === b.quote && a.start.blockId === b.start.blockId && a.start.offset === b.start.offset && a.end.blockId === b.end.blockId && a.end.offset === b.end.offset;
function createNoteComments() {
  const key = new PluginKey("one-comments");
  let view = null;
  let canComment = false;
  let nextId = 0;
  let resumeDraft;
  let reset = false;
  let timer;
  let pending;
  const listeners = /* @__PURE__ */ new Set();
  const notify = () => listeners.forEach((fn) => fn());
  const read = () => view && key.getState(view.state);
  function send(action, restore = false) {
    if (!view || view.isDestroyed || view.composing) return false;
    const tr = view.state.tr.setMeta(key, action).setMeta("addToHistory", false);
    const bookmark = read()?.bookmark;
    if (restore && bookmark) tr.setSelection(bookmark.resolve(tr.doc));
    view.dispatch(tr);
    if (restore) {
      if (!view.editable) {
        const dom = view.dom;
        const temporary = !dom.hasAttribute("tabindex");
        if (temporary) dom.tabIndex = -1;
        dom.focus({ preventScroll: true });
        const { anchor, head } = view.state.selection;
        const a = view.domAtPos(anchor), b = view.domAtPos(head);
        dom.ownerDocument.getSelection()?.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
        if (temporary) dom.removeAttribute("tabindex");
      }
      view.focus();
    }
    return true;
  }
  function openAt(pos) {
    const state = read();
    if (!state) return false;
    const visible = new Map([...state.anchors].filter(([id2, a]) => a.status === "attached" && (!a.resolved || state.active === id2)));
    const id = innermostComment(visible, pos);
    return id !== null && send({ open: id });
  }
  function resume() {
    const state = read();
    if (!view || view.composing || reset || !state?.draft || !resumeDraft?.()) return false;
    const selection = state.bookmark?.resolve(view.state.doc);
    if (selection && !selection.eq(view.state.selection)) {
      view.dispatch(view.state.tr.setSelection(selection).setMeta("addToHistory", false));
    }
    return true;
  }
  function start() {
    if (!view || view.composing || reset) return false;
    if (resume()) return true;
    const { selection: { from, to }, doc } = view.state;
    if (from === to) return openAt(from);
    const range = canComment && commentRange(doc, from, to);
    return !!range && send({ open: { id: ++nextId, status: "attached", range, from, to } });
  }
  const activate = (id) => !!view && !view.composing && !reset && !!read()?.anchors.has(id) && (resume() || send({ open: id }));
  const close = () => send({ open: null }, true);
  const plugin = new Plugin({
    key,
    state: {
      init: empty,
      apply(tr, prev) {
        const action = tr.getMeta(key);
        if (!action && (!tr.docChanged || !prev.anchors.size && !prev.draft)) return prev;
        if (action && "reset" in action) return empty();
        let { anchors, active, draft, bookmark } = prev;
        const lookup = commentLookup(tr.doc);
        if (tr.docChanged) {
          anchors = new Map(Array.from(anchors, ([id, old]) => [id, { ...old, ...mapComment(old, tr, lookup) }]));
          if (draft) draft = { id: draft.id, ...mapComment(draft, tr, lookup) };
          bookmark = bookmark?.map(tr.mapping);
          if (draft?.status === "attached" && bookmark) {
            const { anchor, head } = bookmark.resolve(tr.doc);
            bookmark = (anchor > head ? TextSelection.create(tr.doc, draft.to, draft.from) : TextSelection.create(tr.doc, draft.from, draft.to)).getBookmark();
          }
        }
        if (action && "threads" in action) {
          anchors = new Map(action.threads.map(({ id, range, resolved }) => {
            const old = anchors.get(id);
            const location = old && equalRange(range, old.source) ? old : locateComment(tr.doc, range, lookup);
            return [id, { ...location, source: range, resolved }];
          }));
          if (active !== null && !anchors.has(active)) {
            active = null;
            bookmark = void 0;
          }
        }
        if (action && "open" in action) {
          bookmark = action.open === null ? void 0 : tr.selection.getBookmark();
          active = typeof action.open === "string" ? action.open : null;
          draft = typeof action.open === "string" ? null : action.open;
        }
        const marks = [];
        function highlight({ status, from, to }, selected) {
          if (status === "attached") marks.push(Decoration.inline(from, to, {
            class: selected ? "one-comment-highlight is-active" : "one-comment-highlight"
          }));
        }
        for (const [id, item] of anchors) if (!item.resolved || active === id) highlight(item, active === id);
        if (draft) highlight(draft, true);
        return { anchors, active, draft, bookmark, decorations: DecorationSet.create(tr.doc, marks) };
      }
    },
    props: {
      decorations: (state) => key.getState(state)?.decorations,
      handleClick(editor, pos, event) {
        const span = event.target.closest(".one-comment-highlight");
        const state = read();
        if (!span || !state || event.shiftKey) return false;
        const inside = Math.min(pos, editor.posAtDOM(span, span.childNodes.length) - 1);
        return resume() || openAt(inside);
      },
      // Read-only views also receive DOM events, but skip editing key handlers.
      handleDOMEvents: {
        keydown(_, event) {
          if (event.keyCode === 229 || !isCommentShortcut(event) || !start()) return false;
          event.preventDefault();
          return true;
        }
      },
      handleKeyDown(_, event) {
        const state = read();
        return event.key === "Escape" && !event.isComposing && event.keyCode !== 229 && !!state?.bookmark && close();
      }
    },
    view(editor) {
      view = editor;
      notify();
      return {
        update(_, previous) {
          if (read() !== key.getState(previous)) notify();
        },
        destroy() {
          if (view !== editor) return;
          clearTimeout(timer);
          reset = false;
          pending = void 0;
          view = null;
          notify();
        }
      };
    }
  });
  function sync() {
    clearTimeout(timer);
    if (!view || view.isDestroyed) return;
    if (view.composing) {
      timer = setTimeout(sync, 40);
      return;
    }
    if (reset) {
      reset = false;
      send({ reset: true });
    }
    const threads = pending, anchors = read()?.anchors;
    pending = void 0;
    if (!threads || !anchors) return;
    if (anchors.size === threads.length && threads.every((t) => {
      const old = anchors.get(t.id);
      return old && old.resolved === t.resolved && equalRange(old.source, t.range);
    })) return;
    send({ threads });
  }
  return {
    extension: createExtension({ key: "one-comments", prosemirrorPlugins: [plugin] }),
    start,
    activate,
    close,
    getSnapshot: () => reset ? null : read(),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get view() {
      return view;
    },
    disconnect() {
      canComment = false;
      resumeDraft = pending = void 0;
      reset = !!view;
      sync();
      if (reset) notify();
    },
    connect(threads, allowed, focusDraft) {
      canComment = allowed;
      resumeDraft = focusDraft;
      pending = threads;
      sync();
      return () => {
        pending = void 0;
      };
    }
  };
}
export {
  createNoteComments
};
