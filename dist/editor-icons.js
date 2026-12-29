"use client";

// src/editor-icons.tsx
import { Code2, FileIcon, Image, Minus, Music2, Table2Icon } from "@phil8-li/open-icon-library/react";
import { createElement, forwardRef } from "react";
import { NOTE_ICON_SIZE, NOTE_ICON_STROKE } from "./editor-ui.js";
import { jsx, jsxs } from "react/jsx-runtime";
function noteIcon(name, shapes, filled = false) {
  const Icon = forwardRef(function NoteGlyph({ size = NOTE_ICON_SIZE, strokeWidth = NOTE_ICON_STROKE, ...props }, ref) {
    const labelled = Object.keys(props).some((key) => key.startsWith("aria-") || key === "role");
    return createElement("svg", {
      xmlns: "http://www.w3.org/2000/svg",
      viewBox: "0 0 24 24",
      width: size,
      height: size,
      fill: filled ? "currentColor" : "none",
      stroke: filled ? "none" : "currentColor",
      strokeWidth,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "data-icon": name,
      ...labelled ? {} : { "aria-hidden": true },
      ...props,
      ref
    }, shapes.map(([tag, attrs], key) => createElement(tag, { ...attrs, key })));
  });
  Icon.displayName = name;
  return Icon;
}
var ClearIcon = noteIcon("clear-formatting", [["path", { d: "M4 5h15m-7 0L7 19m8-5 6 6m0-6-6 6" }]]);
var H = (tail) => [["path", { d: "M4 12h8" }], ["path", { d: "M4 18V6" }], ["path", { d: "M12 18V6" }], ["path", { d: tail }]];
var GripVerticalIcon = noteIcon("grip-vertical", [
  ["circle", { cx: 9, cy: 6, r: 1.5 }],
  ["circle", { cx: 15, cy: 6, r: 1.5 }],
  ["circle", { cx: 9, cy: 12, r: 1.5 }],
  ["circle", { cx: 15, cy: 12, r: 1.5 }],
  ["circle", { cx: 9, cy: 18, r: 1.5 }],
  ["circle", { cx: 15, cy: 18, r: 1.5 }]
], true);
var TextIcon = noteIcon("text", [["path", { d: "M4 7V4h16v3" }], ["path", { d: "M9 20h6" }], ["path", { d: "M12 4v16" }]]);
var Heading1Icon = noteIcon("heading-1", H("m17 12 3-2v8"));
var Heading2Icon = noteIcon("heading-2", H("M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1"));
var Heading3Icon = noteIcon("heading-3", [
  ...H("M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2"),
  ["path", { d: "M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2" }]
]);
var ListIcon = noteIcon("list", [
  ["path", { d: "M3 6h.01" }],
  ["path", { d: "M3 12h.01" }],
  ["path", { d: "M3 18h.01" }],
  ["path", { d: "M8 6h13" }],
  ["path", { d: "M8 12h13" }],
  ["path", { d: "M8 18h13" }]
]);
var ListOrderedIcon = noteIcon("list-ordered", [
  ["path", { d: "M10 6h11" }],
  ["path", { d: "M10 12h11" }],
  ["path", { d: "M10 18h11" }],
  ["path", { d: "M4 6h1v4" }],
  ["path", { d: "M4 10h2" }],
  ["path", { d: "M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" }]
]);
var SquareCheckIcon = noteIcon("square-check", [["rect", { x: 3, y: 3, width: 18, height: 18, rx: 2 }], ["path", { d: "m9 12 2 2 4-4" }]]);
var TextQuoteIcon = noteIcon("text-quote", [["path", { d: "M17 6H3" }], ["path", { d: "M21 12H8" }], ["path", { d: "M21 18H8" }], ["path", { d: "M3 12v6" }]]);
var ToggleListIcon = noteIcon("toggle-list", [["path", { d: "m3 8 3 3-3 3" }], ["path", { d: "M10 6h11" }], ["path", { d: "M10 12h11" }], ["path", { d: "M10 18h11" }]]);
var BoldIcon = noteIcon("bold", [["path", { d: "M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8" }]]);
var ItalicIcon = noteIcon("italic", [["path", { d: "M19 4h-9" }], ["path", { d: "M14 20H5" }], ["path", { d: "M15 4 9 20" }]]);
var UnderlineIcon = noteIcon("underline", [["path", { d: "M6 4v6a6 6 0 0 0 12 0V4" }], ["path", { d: "M4 20h16" }]]);
var StrikethroughIcon = noteIcon("strikethrough", [["path", { d: "M16 4H9a3 3 0 0 0-2.83 4" }], ["path", { d: "M14 12a4 4 0 0 1 0 8H6" }], ["path", { d: "M4 12h16" }]]);
var AlignLeftIcon = noteIcon("align-left", [["path", { d: "M21 6H3" }], ["path", { d: "M15 12H3" }], ["path", { d: "M17 18H3" }]]);
var AlignCenterIcon = noteIcon("align-center", [["path", { d: "M21 6H3" }], ["path", { d: "M17 12H7" }], ["path", { d: "M19 18H5" }]]);
var AlignRightIcon = noteIcon("align-right", [["path", { d: "M21 6H3" }], ["path", { d: "M21 12H9" }], ["path", { d: "M21 18H7" }]]);
var AlignJustifyIcon = noteIcon("align-justify", [["path", { d: "M3 6h18" }], ["path", { d: "M3 12h18" }], ["path", { d: "M3 18h18" }]]);
var ArrowDownIcon = noteIcon("arrow-down", [["path", { d: "M12 5v14" }], ["path", { d: "m19 12-7 7-7-7" }]]);
var VideoIcon = noteIcon("video", [
  ["path", { d: "m16 13 5.2 3.5a.5.5 0 0 0 .8-.4V7.9a.5.5 0 0 0-.8-.4L16 11" }],
  ["rect", { x: 2, y: 6, width: 14, height: 12, rx: 2 }]
]);
var BaselineIcon = noteIcon("baseline", [["path", { d: "M4 20h16" }], ["path", { d: "m6 16 6-12 6 12" }], ["path", { d: "M8 12h8" }]]);
var IndentIcon = noteIcon("indent", [["path", { d: "m3 8 4 4-4 4" }], ["path", { d: "M21 12H11" }], ["path", { d: "M21 6H11" }], ["path", { d: "M21 18H11" }]]);
var OutdentIcon = noteIcon("outdent", [["path", { d: "m7 8-4 4 4 4" }], ["path", { d: "M21 12H11" }], ["path", { d: "M21 6H11" }], ["path", { d: "M21 18H11" }]]);
var BLOCK_TYPE_ICONS = {
  paragraph: TextIcon,
  heading1: Heading1Icon,
  heading2: Heading2Icon,
  heading3: Heading3Icon,
  bulletListItem: ListIcon,
  numberedListItem: ListOrderedIcon,
  checkListItem: SquareCheckIcon,
  quote: TextQuoteIcon,
  codeBlock: Code2,
  toggleListItem: ToggleListIcon,
  divider: Minus,
  table: Table2Icon,
  image: Image,
  video: VideoIcon,
  audio: Music2,
  file: FileIcon
};
function MicrophoneIcon({ size = 24, strokeWidth = 2, absoluteStrokeWidth = false, ...props }) {
  const stroke = absoluteStrokeWidth && Number(size) > 0 ? Number(strokeWidth) * 24 / Number(size) : strokeWidth;
  const named = Object.keys(props).some((key) => key.startsWith("aria-") || key === "role");
  return /* @__PURE__ */ jsxs(
    "svg",
    {
      xmlns: "http://www.w3.org/2000/svg",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: stroke,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      focusable: "false",
      ...named ? {} : { "aria-hidden": true },
      ...props,
      children: [
        /* @__PURE__ */ jsx("path", { d: "M12 19v3" }),
        /* @__PURE__ */ jsx("path", { d: "M19 10v2a7 7 0 0 1-14 0v-2" }),
        /* @__PURE__ */ jsx("rect", { x: "9", y: "2", width: "6", height: "13", rx: "3" })
      ]
    }
  );
}
export {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowDownIcon,
  BLOCK_TYPE_ICONS,
  BaselineIcon,
  BoldIcon,
  ClearIcon,
  GripVerticalIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  IndentIcon,
  ItalicIcon,
  ListIcon,
  ListOrderedIcon,
  MicrophoneIcon,
  OutdentIcon,
  SquareCheckIcon,
  StrikethroughIcon,
  TextIcon,
  TextQuoteIcon,
  ToggleListIcon,
  UnderlineIcon,
  VideoIcon
};
