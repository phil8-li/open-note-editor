// src/folder.tsx
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { folderMotion } from "./folder-geometry.js";
import { LibraryContext } from "./note-move.js";
import { jsx, jsxs } from "react/jsx-runtime";
function Folder({ name, count = 0, state = "closed", size, action, folderId, onOpen, onDropNote, motion }) {
  const ref = useRef(null);
  const target = useRef(null);
  const gestures = useContext(LibraryContext)?.gestures;
  const [phase, setPhase] = useState();
  useLayoutEffect(() => {
    if (!gestures || !folderId) return;
    const folder = target.current = { id: folderId, name, node: ref.current, phase: setPhase, motion, drop: onDropNote };
    gestures.folders.set(folderId, folder);
    return () => {
      if (gestures.over === folder) gestures.hover();
      if (gestures.active?.folder === folder) gestures.active.stop();
      gestures.folders.delete(folderId);
      target.current = null;
    };
  }, [gestures, folderId]);
  useLayoutEffect(() => {
    if (target.current) Object.assign(target.current, { name, motion, drop: onDropNote });
  });
  useLayoutEffect(() => {
    const text = ref.current.querySelector(".ods-folder-clip bdi");
    const clip = text.parentElement;
    const observer = new ResizeObserver(() => {
      const distance = Math.max(0, text.offsetWidth - clip.clientWidth);
      clip.style.setProperty("--travel", `${distance}px`);
      clip.style.setProperty("--glide", `${Math.min(7, Math.max(0.8, distance / 32))}s`);
      clip.toggleAttribute("data-clipped", distance > 0);
    });
    observer.observe(clip);
    observer.observe(text);
    return () => observer.disconnect();
  }, []);
  const timing = { ...folderMotion, ...motion };
  const durations = Object.fromEntries(Object.entries(timing).map(([key, value]) => [`--ods-${key}-ms`, `${value}ms`]));
  const sheets = Array.from({ length: Math.min(3, count) }, (_, i) => /* @__PURE__ */ jsx("i", {}, i));
  const stage = /* @__PURE__ */ jsxs("span", { className: "ods-folder-stage", children: [
    /* @__PURE__ */ jsx("svg", { viewBox: "0 0 144 112", children: /* @__PURE__ */ jsx("path", { d: "M2.5 91V30C2.5 17.02 2.5 9.881 7.1905 5.1905S19.02 .5 32 .5H56C66.71 .5 69.65 .5 77 7.5S87.29 14.5 98 14.5H112C124.98 14.5 132.119 14.5 136.8095 19.1905S141.5 31.02 141.5 44V91Z" }) }),
    /* @__PURE__ */ jsx("svg", { viewBox: "0 0 120 94", children: /* @__PURE__ */ jsx("path", { d: "M2.5 76V25C2.5 14.22 2.5 8.291 6.3955 4.3955S16.22 .5 27 .5H46.666667C55.591667 .5 58.041667 .5 64.166667 6.5S72.741667 12.5 81.666667 12.5H93C103.78 12.5 109.709 12.5 113.6045 16.3955S117.5 26.22 117.5 37V76Z" }) }),
    /* @__PURE__ */ jsx("span", { className: "ods-folder-sheets", children: sheets }),
    /* @__PURE__ */ jsx("span", { className: "ods-folder-incoming" }),
    /* @__PURE__ */ jsx("span", { className: "ods-folder-flap" })
  ] });
  return /* @__PURE__ */ jsxs(
    "span",
    {
      "data-slot": "folder",
      "data-size": size,
      "data-state": phase === "held" ? "closed" : phase === "receiving-held" ? "receiving" : phase ?? state,
      "data-held": phase === "held" || phase === "receiving-held" || void 0,
      ref,
      onDragOver: (event) => {
        if (!gestures?.drag || !target.current || !(target.current.drop ?? gestures.persist)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        gestures.hover(target.current);
      },
      onDragLeave: (event) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        if (gestures?.over === target.current) gestures?.hover();
      },
      onDrop: (event) => {
        if (!gestures?.drag || !target.current) return;
        event.preventDefault();
        gestures.release(gestures.drag.id, target.current.id, { x: event.clientX, y: event.clientY });
      },
      children: [
        /* @__PURE__ */ jsxs("span", { className: "ods-folder-art", "aria-hidden": "true", style: durations, children: [
          stage,
          stage
        ] }),
        /* @__PURE__ */ jsx("span", { className: "ods-folder-name", "aria-hidden": onOpen ? true : void 0, children: /* @__PURE__ */ jsx("span", { className: "ods-folder-clip", children: /* @__PURE__ */ jsx("bdi", { children: name }) }) }),
        onOpen && /* @__PURE__ */ jsx("button", { type: "button", className: "ods-folder-open", "aria-label": name, onClick: onOpen }),
        action != null && /* @__PURE__ */ jsx("span", { className: "ods-folder-action", children: action })
      ]
    }
  );
}
function FolderRow({ children }) {
  return /* @__PURE__ */ jsx("div", { "data-slot": "folder-row", children: /* @__PURE__ */ jsx("div", { className: "ods-folder-track", tabIndex: 0, children }) });
}
export {
  Folder,
  FolderRow
};
