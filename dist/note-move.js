// src/note-move.tsx
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flyCard } from "./folder-flight.js";
import { folderMotion } from "./folder-geometry.js";
import { jsx, jsxs } from "react/jsx-runtime";
var Gestures = class {
  constructor(choose) {
    this.choose = choose;
  }
  choose;
  folders = /* @__PURE__ */ new Map();
  cards = /* @__PURE__ */ new Map();
  moving = /* @__PURE__ */ new Map();
  drag;
  over;
  active;
  persist;
  hover(folder) {
    if (this.over === folder) return;
    this.over?.phase(void 0);
    this.over = folder;
    folder?.phase("open");
  }
  endDrag() {
    this.drag = void 0;
    this.hover();
  }
  move = (noteId, folderId) => this.release(noteId, folderId);
  release(noteId, folderId, point) {
    const card = this.cards.get(noteId), folder = this.folders.get(folderId);
    const persist = folder?.drop ?? this.persist;
    if (!folder || !card || !persist) return false;
    this.endDrag();
    this.active?.stop();
    folder.phase("open");
    const timing = { ...folderMotion, ...folder.motion };
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let receipt, remove;
    const doc = folder.node.ownerDocument;
    let arrived = false, held = false, keepOpen = false;
    const over = () => point && folder.node.contains(doc.elementFromPoint(point.x, point.y));
    const check = () => {
      if (!arrived || over()) return;
      keepOpen = false;
      if (held) stop();
      else folder.phase("receiving");
    };
    const pointer = (event) => {
      point = { x: event.clientX, y: event.clientY };
      check();
    };
    const token = {};
    let pending = true, animating = true;
    const show = () => {
      if (this.moving.get(card) === token) {
        this.moving.delete(card);
        delete card.dataset.moving;
      }
    };
    const maybeShow = () => {
      if (!animating && !pending) show();
    };
    const stop = () => {
      window.clearTimeout(receipt);
      remove?.();
      animating = false;
      maybeShow();
      doc.removeEventListener("pointermove", pointer);
      doc.removeEventListener("scroll", check, true);
      window.removeEventListener("blur", stop);
      folder.phase(void 0);
      if (this.active?.stop === stop) this.active = void 0;
    };
    this.active = { folder, stop };
    if (point && !matchMedia("(pointer: coarse)").matches) {
      doc.addEventListener("pointermove", pointer);
      doc.addEventListener("scroll", check, true);
      window.addEventListener("blur", stop);
    } else point = void 0;
    const arrive = () => {
      arrived = true;
      keepOpen = !!over();
      folder.phase(keepOpen ? "receiving-held" : "receiving");
      receipt = window.setTimeout(() => {
        animating = false;
        maybeShow();
        if (!keepOpen || !over()) {
          stop();
          return;
        }
        remove?.();
        held = true;
        folder.phase("held");
      }, timing.receipt);
    };
    if (!reduced && timing.flight > 0) remove = flyCard(card, folder.node, timing.flight, arrive);
    this.moving.set(card, token);
    card.dataset.moving = "";
    const settle = () => {
      pending = false;
      maybeShow();
    };
    const reject = () => {
      pending = false;
      if (this.active?.stop === stop) stop();
      else maybeShow();
    };
    try {
      const result = persist(noteId, folderId);
      if (result === false) {
        reject();
        return false;
      }
      if (result != null && typeof result.then === "function") {
        Promise.resolve(result).then((ok) => {
          if (ok === false) reject();
          else settle();
        }, reject);
      } else settle();
      if (!remove && this.active?.stop === stop) {
        if (reduced && !point) receipt = window.setTimeout(arrive, timing.receipt);
        else arrive();
      }
    } catch {
      reject();
      return false;
    }
    return true;
  }
};
var LibraryContext = createContext(null);
function useMoveNote() {
  return useContext(LibraryContext)?.gestures.move;
}
function NoteLibrary({ children, onMoveNote, moveLabel = "Move to folder", cancelLabel = "Cancel" }) {
  const [source, choose] = useState(null);
  const [gestures] = useState(() => new Gestures(choose));
  const dialog = useRef(null);
  const context = useMemo(() => ({ gestures, moveLabel }), [gestures, moveLabel]);
  useLayoutEffect(() => {
    gestures.persist = onMoveNote;
  }, [gestures, onMoveNote]);
  useLayoutEffect(() => () => {
    gestures.endDrag();
    gestures.active?.stop();
    for (const card of gestures.moving.keys()) delete card.dataset.moving;
    gestures.moving.clear();
  }, [gestures]);
  useLayoutEffect(() => {
    if (source) dialog.current?.showModal();
  }, [source]);
  return /* @__PURE__ */ jsxs(LibraryContext.Provider, { value: context, children: [
    children,
    source && /* @__PURE__ */ jsxs("dialog", { ref: dialog, className: "one-note-destinations", role: "dialog", "aria-label": moveLabel, onClose: () => choose(null), children: [
      /* @__PURE__ */ jsx("strong", { children: moveLabel }),
      [...gestures.folders.values()].filter((folder) => folder.drop || onMoveNote).map((folder) => /* @__PURE__ */ jsx("button", { type: "button", onClick: () => {
        dialog.current?.close();
        if (gestures.cards.get(source.id) === source.node && gestures.move(source.id, folder.id)) {
          folder.node.querySelector(".ods-folder-open")?.focus({ preventScroll: true });
        }
      }, children: folder.name }, folder.id)),
      /* @__PURE__ */ jsx("button", { type: "button", onClick: () => dialog.current?.close(), children: cancelLabel })
    ] })
  ] });
}
export {
  LibraryContext,
  NoteLibrary,
  useMoveNote
};
