// src/note-card.tsx
import { useContext, useLayoutEffect, useRef } from "react";
import { LibraryContext } from "./note-move.js";
import { jsx, jsxs } from "react/jsx-runtime";
function NoteCard({ noteId, title, excerpt, date, thumbnail, onOpen, untitled = "Untitled", empty = "No content" }) {
  const name = title?.trim() || untitled;
  const text = excerpt?.trim();
  const ref = useRef(null);
  const library = useContext(LibraryContext);
  const gestures = noteId ? library?.gestures : void 0;
  useLayoutEffect(() => {
    if (!gestures || !noteId) return;
    const node = ref.current;
    gestures.cards.set(noteId, node);
    return () => {
      if (gestures.drag?.node === node) gestures.endDrag();
      gestures.cards.delete(noteId);
      if (gestures.moving.delete(node)) delete node.dataset.moving;
    };
  }, [gestures, noteId]);
  const choose = () => gestures?.choose({ id: noteId, node: ref.current });
  return /* @__PURE__ */ jsxs(
    "article",
    {
      "data-slot": "note-card",
      className: "one-note-card",
      ref,
      draggable: !!gestures,
      onDragStart: (event) => {
        if (!gestures || !noteId) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-open-note", "move");
        gestures.drag = { id: noteId, node: event.currentTarget };
      },
      onDragEnd: () => gestures?.endDrag(),
      onKeyDown: (event) => {
        if (gestures && !event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "m") {
          event.preventDefault();
          choose();
        }
      },
      children: [
        /* @__PURE__ */ jsx("strong", { children: onOpen ? /* @__PURE__ */ jsx("button", { type: "button", className: "one-card-open", onClick: onOpen, children: name }) : name }),
        (text || !thumbnail) && /* @__PURE__ */ jsx("span", { className: "one-card-excerpt", children: text || empty }),
        thumbnail != null && /* @__PURE__ */ jsx("div", { className: "one-card-thumbnail", children: thumbnail }),
        date && /* @__PURE__ */ jsx("span", { className: "one-card-date", children: date }),
        gestures && /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "one-card-move",
            "aria-label": `${library.moveLabel}: ${name}`,
            "aria-haspopup": "dialog",
            "aria-keyshortcuts": "M",
            onClick: choose,
            children: "\u2022\u2022\u2022"
          }
        )
      ]
    }
  );
}
export {
  NoteCard
};
