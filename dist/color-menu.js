"use client";

// src/color-menu.tsx
import { useBlockNoteEditor, useEditorState } from "@blocknote/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isComposingKey } from "./editor-ui.js";
import { COLOR_KINDS, selectionColorKinds } from "./selection-commands.js";
import { jsx, jsxs } from "react/jsx-runtime";
var NOTE_COLORS = ["default", "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"];
var COLS = NOTE_COLORS.length;
var TOTAL_CELLS = COLOR_KINDS.length * COLS;
var COLOR_FORCED_CODE = {
  default: "\xD8",
  gray: "Gy",
  brown: "Br",
  red: "Rd",
  orange: "Or",
  yellow: "Yl",
  green: "Gn",
  blue: "Bl",
  purple: "Pu",
  pink: "Pk"
};
var colorLabel = (color) => color === "default" ? "None" : color[0].toUpperCase() + color.slice(1);
function describeCell(index) {
  const safe = (index % TOTAL_CELLS + TOTAL_CELLS) % TOTAL_CELLS;
  const row = Math.floor(safe / COLS);
  const col = safe % COLS;
  const kindLabel = row === 0 ? "Text" : "Highlight";
  return `${kindLabel}: ${colorLabel(NOTE_COLORS[col])}`;
}
function moveSwatchFocus(index, key, cols = COLS, rtl = false) {
  const safeCols = Math.max(1, Math.min(COLS, cols));
  const safe = (index % TOTAL_CELLS + TOTAL_CELLS) % TOTAL_CELLS;
  const visualRows = Math.ceil(TOTAL_CELLS / safeCols);
  const vRow = Math.floor(safe / safeCols);
  const vCol = safe % safeCols;
  if (rtl && (key === "ArrowLeft" || key === "ArrowRight")) {
    key = key === "ArrowLeft" ? "ArrowRight" : "ArrowLeft";
  }
  switch (key) {
    case "ArrowRight": {
      const nextCol = (vCol + 1) % safeCols;
      const nextIdx = vRow * safeCols + nextCol;
      return nextIdx < TOTAL_CELLS ? nextIdx : vRow * safeCols;
    }
    case "ArrowLeft": {
      const prevCol = (vCol - 1 + safeCols) % safeCols;
      const prevIdx = vRow * safeCols + prevCol;
      return prevIdx < TOTAL_CELLS ? prevIdx : Math.min(TOTAL_CELLS - 1, vRow * safeCols + safeCols - 1);
    }
    case "ArrowDown":
      return (vRow + 1) % visualRows * safeCols + vCol;
    case "ArrowUp":
      return (vRow - 1 + visualRows) % visualRows * safeCols + vCol;
    case "Home":
      return vRow * safeCols;
    case "End":
      return Math.min(TOTAL_CELLS - 1, vRow * safeCols + safeCols - 1);
    default:
      return null;
  }
}
function ColorSwatchGrid({
  scope,
  autoFocus = false,
  onLayout,
  onDone
}) {
  const editor = useBlockNoteEditor();
  const cellRefs = useRef([]);
  useLayoutEffect(() => {
    onLayout?.();
  }, [onLayout]);
  const active = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      if (scope.kind === "selection") {
        const styles = ed.getActiveStyles();
        return {
          textColor: styles.textColor || "default",
          backgroundColor: styles.backgroundColor || "default"
        };
      }
      const blocks = scope.blockIds.map((id) => {
        try {
          return ed.getBlock(id);
        } catch {
          return void 0;
        }
      }).filter(Boolean);
      const readProp = (prop) => {
        if (!blocks.length) return "default";
        const first = blocks[0]?.props?.[prop] || "default";
        return blocks.every((b) => (b?.props?.[prop] || "default") === first) ? first : "";
      };
      return {
        textColor: readProp("textColor"),
        backgroundColor: readProp("backgroundColor")
      };
    }
  });
  const kinds = scope.kind === "selection" ? selectionColorKinds(editor) : COLOR_KINDS;
  const activeTextIdx = kinds.includes("textColor") ? NOTE_COLORS.indexOf(active.textColor) : -1;
  const activeBgIdx = kinds.includes("backgroundColor") ? NOTE_COLORS.indexOf(active.backgroundColor) : -1;
  const initialFocusIndex = activeTextIdx > 0 ? activeTextIdx : activeBgIdx > 0 || !kinds.includes("textColor") ? COLS + Math.max(0, activeBgIdx) : 0;
  const [focusedIndex, setFocusedIndex] = useState(initialFocusIndex);
  const [previewIndex, setPreviewIndex] = useState(null);
  useEffect(() => {
    setFocusedIndex((current) => current >= 0 && current < TOTAL_CELLS ? current : 0);
  }, []);
  useEffect(() => {
    if (!autoFocus) return;
    const target = cellRefs.current[initialFocusIndex] ?? cellRefs.current[0];
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      target.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [autoFocus, initialFocusIndex]);
  const apply = useCallback((kind, color) => {
    if (!editor.isEditable || editor.prosemirrorView.composing) return;
    if (scope.kind === "selection") {
      if (color === "default") editor.removeStyles({ [kind]: color });
      else editor.addStyles({ [kind]: color });
    } else {
      editor.transact(() => {
        for (const id of scope.blockIds) {
          const block = editor.getBlock(id);
          if (block && kind in (block.props ?? {})) editor.updateBlock(block, { props: { [kind]: color } });
        }
      });
    }
    onDone?.({ restoreTrigger: false });
    setTimeout(() => editor.focus());
  }, [editor, onDone, scope]);
  const onCellKeyDown = useCallback((index, event) => {
    if (isComposingKey(event.nativeEvent, editor.prosemirrorView)) {
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onDone?.({ restoreTrigger: true });
      return;
    }
    const coarse = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const next = moveSwatchFocus(index, event.key, coarse ? 5 : COLS, rtl);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    const target = cellRefs.current[next] ? next : (next + COLS) % TOTAL_CELLS;
    setFocusedIndex(target);
    setPreviewIndex(target);
    cellRefs.current[target]?.focus();
  }, [editor, onDone]);
  const statusText = describeCell(previewIndex ?? focusedIndex);
  return /* @__PURE__ */ jsxs("div", { className: "one-swatches", role: "group", "aria-label": "Colour", children: [
    /* @__PURE__ */ jsx("div", { className: "one-swatch-status", "aria-live": "polite", children: statusText }),
    COLOR_KINDS.map((kind, rowIndex) => {
      if (!kinds.includes(kind)) return null;
      const isText = kind === "textColor";
      const activeColor = isText ? active.textColor : active.backgroundColor;
      const groupLabel = isText ? "Text" : "Highlight";
      return /* @__PURE__ */ jsxs("div", { className: "one-swatch-group", role: "group", "aria-label": isText ? "Text colour" : "Highlight colour", children: [
        /* @__PURE__ */ jsx("span", { className: "one-swatch-label", "aria-hidden": "true", children: groupLabel }),
        /* @__PURE__ */ jsx("div", { className: "one-swatch-row", children: NOTE_COLORS.map((color, colIndex) => {
          const flatIndex = rowIndex * COLS + colIndex;
          const pressed = activeColor === color;
          const isNone = color === "default";
          return /* @__PURE__ */ jsx(
            "button",
            {
              ref: (el) => {
                cellRefs.current[flatIndex] = el;
              },
              type: "button",
              className: "one-swatch",
              tabIndex: flatIndex === focusedIndex ? 0 : -1,
              "aria-label": `${isText ? "Text" : "Highlight"}: ${colorLabel(color)}`,
              "aria-pressed": pressed,
              "data-none": isNone ? "" : void 0,
              "data-forced-code": COLOR_FORCED_CODE[color],
              ...isText ? { "data-text-color": color } : { "data-background-color": color },
              onMouseEnter: () => setPreviewIndex(flatIndex),
              onMouseLeave: () => setPreviewIndex(null),
              onFocus: () => {
                setFocusedIndex(flatIndex);
                setPreviewIndex(flatIndex);
              },
              onMouseDown: (event) => event.preventDefault(),
              onKeyDown: (event) => onCellKeyDown(flatIndex, event),
              onClick: () => apply(kind, color),
              children: isNone ? null : isText ? /* @__PURE__ */ jsx("span", { children: "A" }) : null
            },
            color
          );
        }) })
      ] }, kind);
    })
  ] });
}
export {
  ColorSwatchGrid,
  NOTE_COLORS,
  moveSwatchFocus
};
