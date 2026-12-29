// src/comment-extension.ts
import { createExtension } from "@blocknote/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { isCommentShortcut } from "./selection-commands.js";
import {
  commentChanges,
  commentLookup,
  commentRange,
  innermostComment,
  locateComment,
  mapComment
} from "./comment-model.js";
var empty = () => ({ anchors: /* @__PURE__ */ new Map(), active: null, draft: null, parked: null, ui: {}, decorations: DecorationSet.empty });
var equalRange = (a, b) => a === b || !!a && !!b && a.version === 1 && b.version === 1 && a.revision === b.revision && a.unique === b.unique && a.before === b.before && a.after === b.after && a.quote === b.quote && a.start.blockId === b.start.blockId && a.start.offset === b.start.offset && a.end.blockId === b.end.blockId && a.end.offset === b.end.offset;
function createNoteComments() {
  const key = new PluginKey("one-comments");
  let view = null;
  let canComment = false;
  let nextId = 0;
  let revision;
  let previousRevision;
  const local = /* @__PURE__ */ new Map();
  const drafts = {
    get: (id) => local.get(id),
    set(id, value) {
      if (value) local.set(id, value);
      else local.delete(id);
    }
  };
  let store = drafts;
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
    if ("open" in action && read()?.draft && store.get("new")) saveDraftRange();
    const bookmark = read()?.bookmark;
    if (restore && bookmark) tr.setSelection(bookmark.resolve(tr.doc));
    const parked = read()?.parked;
    if (parked?.status === "attached" && "open" in action && action.open === parked) {
      tr.setSelection(parked.backward ? TextSelection.create(tr.doc, parked.to, parked.from) : TextSelection.create(tr.doc, parked.from, parked.to));
    }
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
    if (reopenDraft()) return true;
    const range = canComment && commentRange(doc, from, to, revision);
    if (!range) return false;
    const lookup = commentLookup(doc);
    const location = lookup(range.start.blockId) && lookup(range.end.blockId) ? { status: "attached", range, from, to } : locateComment(doc, range, revision, lookup);
    return send({ open: { id: ++nextId, ...location, backward: view.state.selection.anchor === to } });
  }
  function reopenDraft() {
    const parked = read()?.parked;
    return !!parked && canComment && !reset && send({ open: parked });
  }
  const activate = (id) => !!view && !view.composing && !reset && !!read()?.anchors.has(id) && (!store.get("new") && resume() || send({ open: id }));
  const close = () => send({ open: null }, true);
  function draftRange() {
    const draft = read()?.draft;
    return view && draft?.status === "attached" ? commentRange(view.state.doc, draft.from, draft.to, revision) : null;
  }
  function saveDraftRange() {
    const item = read()?.draft ?? read()?.parked;
    const saved = store.get("new");
    if (!saved || !view || item?.status !== "attached") return;
    const range = commentRange(view.state.doc, item.from, item.to, revision);
    if (range) store.set("new", { ...saved, range });
  }
  function discard(id) {
    const state = read();
    if (state?.draft?.id !== id && state?.parked?.id !== id) return;
    store.set("new", void 0);
    if (state.draft) close();
    else send({ discard: true });
  }
  function reuse(old, range) {
    const newlyVerified = revision !== void 0 && revision !== previousRevision && range?.revision === revision;
    return equalRange(old.range, range) && !(newlyVerified && old.status !== "attached" && !old.remembered);
  }
  const plugin = new Plugin({
    key,
    state: {
      init: empty,
      apply(tr, prev) {
        const action = tr.getMeta(key);
        if (!action && (!tr.docChanged || !prev.anchors.size && !prev.draft && !prev.parked)) return prev;
        if (action && "reset" in action) return empty();
        let { anchors, active, draft, parked, bookmark, decorations, ui } = prev;
        const marks = [];
        function highlight({ status, from, to }, selected, id) {
          if (status === "attached") marks.push(Decoration.inline(from, to, {
            class: selected ? "one-comment-highlight is-active" : "one-comment-highlight"
          }, { id }));
        }
        if (tr.docChanged) {
          let map2 = function(old, id) {
            const next = mapComment(old, tr, change);
            if (next.status !== old.status) {
              ui = {};
              repair.add(id);
            }
            return next;
          };
          var map = map2;
          const change = commentChanges(tr);
          const repair = /* @__PURE__ */ new Set();
          decorations = decorations.map(tr.mapping, tr.doc, { onRemove: (spec) => repair.add(spec.id) });
          anchors = /* @__PURE__ */ new Map();
          for (const [id, old] of prev.anchors) {
            const next = map2(old, id);
            anchors.set(id, next === old ? old : { ...next, resolved: old.resolved });
          }
          if (draft) draft = { ...map2(draft), id: draft.id, backward: draft.backward };
          if (parked) parked = { ...map2(parked), id: parked.id, backward: parked.backward };
          if (repair.size) {
            decorations = decorations.remove(decorations.find(void 0, void 0, (spec) => repair.has(spec.id)));
            for (const id of repair) {
              const item = id === void 0 ? draft : anchors.get(id);
              if (item && (!("resolved" in item) || !item.resolved || active === id)) highlight(item, id === void 0 || active === id, id);
            }
            decorations = decorations.add(tr.doc, marks);
          }
          bookmark = bookmark?.map(tr.mapping);
          if (draft?.status === "attached" && bookmark) {
            const { anchor, head } = bookmark.resolve(tr.doc);
            bookmark = (anchor > head ? TextSelection.create(tr.doc, draft.to, draft.from) : TextSelection.create(tr.doc, draft.from, draft.to)).getBookmark();
          }
          return {
            anchors,
            active,
            draft,
            parked,
            bookmark,
            decorations,
            ui,
            edited: change.identities.size ? void 0 : new Set(change.edited.keys())
          };
        }
        if (action && "threads" in action) {
          const lookup = commentLookup(tr.doc);
          anchors = new Map(action.threads.map(({ id, range, resolved }) => {
            const old = anchors.get(id);
            const location = old && reuse(old, range) ? old : locateComment(tr.doc, range, revision, lookup);
            return [id, { ...location, resolved }];
          }));
          if (action.restore) parked = { ...locateComment(tr.doc, action.restore, revision, lookup), id: ++nextId };
          if (active !== null && !anchors.has(active)) {
            active = null;
            bookmark = void 0;
          }
        }
        if (action && "open" in action) {
          bookmark = action.open === null ? void 0 : tr.selection.getBookmark();
          active = typeof action.open === "string" ? action.open : null;
          if (draft && store.get("new")?.body.trim()) parked = draft;
          draft = typeof action.open === "string" ? null : action.open;
          if (draft) parked = null;
        }
        if (action && "discard" in action) parked = null;
        for (const [id, item] of anchors) if (!item.resolved || active === id) highlight(item, active === id, id);
        if (draft) highlight(draft, true);
        return { anchors, active, draft, parked, bookmark, ui: {}, decorations: DecorationSet.create(tr.doc, marks) };
      }
    },
    props: {
      decorations: (state) => key.getState(state)?.decorations,
      handleClick(editor, pos, event) {
        const span = event.target.closest(".one-comment-highlight");
        const state = read();
        if (!span || !state || event.shiftKey) return false;
        const inside = Math.min(pos, editor.posAtDOM(span, span.childNodes.length) - 1);
        return openAt(inside);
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
          saveDraftRange();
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
    const restore = !read()?.draft && !read()?.parked ? store.get("new")?.range : void 0;
    const unchanged = !restore && anchors.size === threads.length && threads.every((t) => {
      const old = anchors.get(t.id);
      return old && old.resolved === t.resolved && reuse(old, t.range);
    });
    if (!unchanged) send({ threads, restore });
    previousRevision = revision;
  }
  return {
    extension: createExtension({ key: "one-comments", prosemirrorPlugins: [plugin] }),
    start,
    activate,
    close,
    discard,
    drafts,
    draftRange,
    resumeDraft: reopenDraft,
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
      saveDraftRange();
      canComment = false;
      resumeDraft = pending = void 0;
      reset = !!view;
      sync();
      if (reset) notify();
    },
    connect(threads, allowed, focusDraft, savedRevision, draftStore = drafts) {
      store = draftStore;
      revision = savedRevision;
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
