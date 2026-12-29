// src/editor-ui.ts
import { prefersReducedMotion } from "./reduced-motion.js";
function isComposingKey(event, view) {
  return event.isComposing || event.keyCode === 229 || !!view?.composing;
}
function isApplePlatform() {
  if (typeof navigator === "undefined") return false;
  const platform = navigator.userAgentData?.platform ?? navigator.platform ?? "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}
var APPLE_MODIFIERS = { Ctrl: "\u2303", Alt: "\u2325", Shift: "\u21E7", Mod: "\u2318", Meta: "\u2318" };
var OTHER_MODIFIERS = { Ctrl: "Ctrl", Alt: "Alt", Shift: "Shift", Mod: "Ctrl", Meta: "Win" };
var APPLE_ORDER = ["Ctrl", "Alt", "Shift", "Mod", "Meta"];
var OTHER_ORDER = ["Mod", "Ctrl", "Meta", "Alt", "Shift"];
var APPLE_KEYS = {
  Enter: "\u21B5",
  ArrowUp: "\u2191",
  ArrowDown: "\u2193",
  ArrowLeft: "\u2190",
  ArrowRight: "\u2192",
  Backspace: "\u232B",
  Delete: "\u2326",
  Escape: "Esc",
  Tab: "\u21E5",
  Space: "Space"
};
var OTHER_KEYS = {
  Enter: "Enter",
  ArrowUp: "\u2191",
  ArrowDown: "\u2193",
  ArrowLeft: "\u2190",
  ArrowRight: "\u2192",
  Backspace: "Backspace",
  Delete: "Del",
  Escape: "Esc",
  Tab: "Tab",
  Space: "Space"
};
var ARIA_KEYS = { Space: "Space", Escape: "Escape", Delete: "Delete" };
function parseChord(chord) {
  const parts = chord.split(/-(?!$)/);
  const key = parts.pop() ?? "";
  const modifiers = parts.map((part) => part === "Control" ? "Ctrl" : part === "Cmd" ? "Mod" : part);
  return { modifiers, key };
}
function ordered(modifiers, order) {
  return [...modifiers].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}
function formatShortcut(chord, apple = isApplePlatform()) {
  const { modifiers, key } = parseChord(chord);
  const keys = apple ? APPLE_KEYS : OTHER_KEYS;
  const label = keys[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  if (apple) return ordered(modifiers, APPLE_ORDER).map((m) => APPLE_MODIFIERS[m] ?? m).join("") + label;
  return [...ordered(modifiers, OTHER_ORDER).map((m) => OTHER_MODIFIERS[m] ?? m), label].join("+");
}
function ariaKeyshortcuts(chord, apple = isApplePlatform()) {
  const { modifiers, key } = parseChord(chord);
  const names = ordered(modifiers, OTHER_ORDER).map((m) => m === "Mod" ? apple ? "Meta" : "Control" : m === "Ctrl" ? "Control" : m);
  return [...names, ARIA_KEYS[key] ?? (key.length === 1 ? key.toUpperCase() : key)].join("+");
}
var NOTE_BLOCK_TYPES = [
  { id: "paragraph", title: "Text", block: { type: "paragraph" }, group: "text", aliases: ["paragraph", "p", "plain"], shortcut: "Mod-Alt-0", turnInto: true },
  { id: "heading1", title: "Heading 1", block: { type: "heading", props: { level: 1 } }, group: "text", aliases: ["h1", "title", "heading"], markdown: "#", shortcut: "Mod-Alt-1", turnInto: true },
  { id: "heading2", title: "Heading 2", block: { type: "heading", props: { level: 2 } }, group: "text", aliases: ["h2", "subtitle", "heading"], markdown: "##", shortcut: "Mod-Alt-2", turnInto: true },
  { id: "heading3", title: "Heading 3", block: { type: "heading", props: { level: 3 } }, group: "text", aliases: ["h3", "subheading", "heading"], markdown: "###", shortcut: "Mod-Alt-3", turnInto: true },
  { id: "bulletListItem", title: "Bulleted list", block: { type: "bulletListItem" }, group: "text", aliases: ["ul", "bullet", "list", "unordered"], markdown: "-", shortcut: "Mod-Shift-8", turnInto: true },
  { id: "numberedListItem", title: "Numbered list", block: { type: "numberedListItem" }, group: "text", aliases: ["ol", "numbered", "ordered", "list", "steps"], markdown: "1.", shortcut: "Mod-Shift-7", turnInto: true },
  { id: "checkListItem", title: "To-do", block: { type: "checkListItem" }, group: "text", aliases: ["todo", "task", "check", "checkbox", "checklist", "[]"], markdown: "[]", shortcut: "Mod-Shift-9", turnInto: true },
  { id: "quote", title: "Quote", block: { type: "quote" }, group: "text", aliases: ["blockquote", "citation", ">"], markdown: ">", shortcut: "Mod-Alt-q", turnInto: true },
  { id: "codeBlock", title: "Code", block: { type: "codeBlock" }, group: "text", aliases: ["code block", "pre", "snippet", "```"], markdown: "```", turnInto: true },
  { id: "toggleListItem", title: "Toggle list", block: { type: "toggleListItem" }, group: "text", aliases: ["toggle", "collapse", "details"], shortcut: "Mod-Shift-6", turnInto: true },
  { id: "divider", title: "Divider", block: { type: "divider" }, group: "structure", aliases: ["hr", "line", "rule", "separator", "---"], markdown: "---", turnInto: false },
  { id: "table", title: "Table", block: { type: "table" }, group: "structure", aliases: ["grid", "rows", "columns"], turnInto: false },
  { id: "image", title: "Image", block: { type: "image" }, group: "media", aliases: ["picture", "photo", "img"], turnInto: false },
  { id: "video", title: "Video", block: { type: "video" }, group: "media", aliases: ["movie", "clip"], turnInto: false },
  { id: "audio", title: "Audio", block: { type: "audio" }, group: "media", aliases: ["sound", "music", "recording"], turnInto: false },
  { id: "file", title: "File", block: { type: "file" }, group: "media", aliases: ["attachment", "upload", "pdf"], turnInto: false }
];
function blockTypeOf(block) {
  return NOTE_BLOCK_TYPES.find((entry) => entry.block.type === block.type && (entry.block.props?.level === void 0 || entry.block.props.level === block.props?.level));
}
function matchesBlockType(entry, query) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [entry.title, ...entry.aliases].some((term) => term.toLowerCase().split(/\s+/).some((word) => word.startsWith(q)) || term.toLowerCase().startsWith(q));
}
var AI_LABELS = {
  note: "Format note",
  noteBusy: "Formatting note\u2026",
  noteTooltip: "Format with AI",
  selection: "Format",
  selectionLong: "Format selection",
  selectionBusy: "Formatting selection\u2026",
  selectionUnavailable: "Nothing to format",
  insert: "Format note with AI",
  voiceAuto: "Format after dictation"
};
var NOTE_SHORTCUTS = {
  formatNote: "Mod-Shift-Enter",
  formatSelection: "Mod-Shift-f",
  blockMenu: "Mod-/",
  moveUp: "Mod-Shift-ArrowUp",
  moveDown: "Mod-Shift-ArrowDown",
  duplicate: "Mod-d",
  toggleCheck: "Mod-Enter",
  link: "Mod-k",
  comment: "Mod-Alt-m",
  undo: "Mod-z"
};
var NOTE_ICON_SIZE = 16;
var NOTE_ICON_COMPACT = 14;
var NOTE_ICON_MICRO = 12;
var NOTE_ICON_STROKE = 1.75;
function getAiCommandState(params) {
  const visible = Boolean(params.actions?.ai && params.actions?.editable);
  const busy = Boolean(params.actions?.busy);
  const eligible = params.eligible ?? true;
  return {
    visible,
    enabled: visible && !busy && eligible,
    busy
  };
}
var MOTION = {
  instant: 0,
  press: 90,
  hover: 120,
  in: 120,
  out: 80,
  exit: 150,
  reveal: 220,
  resize: 280,
  reducedFade: 120,
  easeReveal: "cubic-bezier(.22, 1, .36, 1)",
  easeExit: "cubic-bezier(.4, 0, 1, 1)",
  easeStandard: "cubic-bezier(.2, 0, 0, 1)"
};
function floatingTransition(kind, reduced = prefersReducedMotion()) {
  const scale = kind === "toolbar" && !reduced ? { scale: "0.98" } : {};
  const baseClose = kind === "menu" ? MOTION.exit : MOTION.out;
  const closeDuration = reduced ? Math.min(baseClose, MOTION.out) : baseClose;
  return {
    duration: { open: kind === "menu" ? MOTION.instant : MOTION.in, close: closeDuration },
    initial: { opacity: 0, ...scale },
    open: { opacity: 1, ...kind === "toolbar" && !reduced ? { scale: "1" } : {} },
    close: { opacity: 0, pointerEvents: "none", ...scale }
  };
}
export {
  AI_LABELS,
  MOTION,
  NOTE_BLOCK_TYPES,
  NOTE_ICON_COMPACT,
  NOTE_ICON_MICRO,
  NOTE_ICON_SIZE,
  NOTE_ICON_STROKE,
  NOTE_SHORTCUTS,
  ariaKeyshortcuts,
  blockTypeOf,
  floatingTransition,
  formatShortcut,
  getAiCommandState,
  isApplePlatform,
  isComposingKey,
  matchesBlockType
};
