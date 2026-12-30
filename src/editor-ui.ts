/**
 * Shared, React-free helpers for every editing surface (one-design/SPEC.md §2, §6, §7):
 * one shortcut formatter, one block-type catalog, one motion vocabulary. Surfaces import these
 * instead of re-deriving labels, orders or durations, so the slash menu, Turn into, the block menu
 * and tooltips always agree.
 */
import type { FloatingUIOptions } from "@blocknote/react"
import { prefersReducedMotion } from "./reduced-motion.ts"

// ---------------------------------------------------------------------------------------------
// Platform & shortcuts
// ---------------------------------------------------------------------------------------------

export function isComposingKey(event: KeyboardEvent, view?: { composing: boolean }): boolean {
  return event.isComposing || event.keyCode === 229 || !!view?.composing
}

export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? ""
  return /mac|iphone|ipad|ipod/i.test(platform)
}

const APPLE_MODIFIERS: Record<string, string> = { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Mod: "⌘", Meta: "⌘" }
const OTHER_MODIFIERS: Record<string, string> = { Ctrl: "Ctrl", Alt: "Alt", Shift: "Shift", Mod: "Ctrl", Meta: "Win" }
/** Apple's canonical order is Control, Option, Shift, Command; elsewhere Ctrl+Alt+Shift+Key. */
const APPLE_ORDER = ["Ctrl", "Alt", "Shift", "Mod", "Meta"]
const OTHER_ORDER = ["Mod", "Ctrl", "Meta", "Alt", "Shift"]
const APPLE_KEYS: Record<string, string> = {
  Enter: "↵", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Backspace: "⌫", Delete: "⌦",
  Escape: "Esc", Tab: "⇥", Space: "Space",
}
const OTHER_KEYS: Record<string, string> = {
  Enter: "Enter", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Backspace: "Backspace", Delete: "Del",
  Escape: "Esc", Tab: "Tab", Space: "Space",
}
const ARIA_KEYS: Record<string, string> = { Space: "Space", Escape: "Escape", Delete: "Delete" }

/** Splits a ProseMirror-style chord ("Mod-Alt-1", "Mod-Shift-ArrowUp", "Mod-/") into modifiers and key. */
function parseChord(chord: string): { modifiers: string[]; key: string } {
  const parts = chord.split(/-(?!$)/)
  const key = parts.pop() ?? ""
  const modifiers = parts.map(part => part === "Control" ? "Ctrl" : part === "Cmd" ? "Mod" : part)
  return { modifiers, key }
}

function ordered(modifiers: string[], order: readonly string[]): string[] {
  return [...modifiers].sort((a, b) => order.indexOf(a) - order.indexOf(b))
}

/**
 * The one human-readable shortcut label. Apple: "⌘⌥1", "⌘⇧↑", "⌘B". Elsewhere: "Ctrl+Alt+1".
 * Never uppercase words; single letters are shown as capitals. Pass `apple` to force a platform.
 */
export function formatShortcut(chord: string, apple = isApplePlatform()): string {
  const { modifiers, key } = parseChord(chord)
  const keys = apple ? APPLE_KEYS : OTHER_KEYS
  const label = keys[key] ?? (key.length === 1 ? key.toUpperCase() : key)
  if (apple) return ordered(modifiers, APPLE_ORDER).map(m => APPLE_MODIFIERS[m] ?? m).join("") + label
  return [...ordered(modifiers, OTHER_ORDER).map(m => OTHER_MODIFIERS[m] ?? m), label].join("+")
}

/** The matching `aria-keyshortcuts` value ("Meta+Alt+1" / "Control+Alt+1"). */
export function ariaKeyshortcuts(chord: string, apple = isApplePlatform()): string {
  const { modifiers, key } = parseChord(chord)
  const names = ordered(modifiers, OTHER_ORDER).map(m => m === "Mod" ? (apple ? "Meta" : "Control") : m === "Ctrl" ? "Control" : m)
  return [...names, ARIA_KEYS[key] ?? (key.length === 1 ? key.toUpperCase() : key)].join("+")
}

// ---------------------------------------------------------------------------------------------
// The one block-type catalog (Insert menu, Turn into, Block menu)
// ---------------------------------------------------------------------------------------------

export type NoteBlockTypeId =
  | "paragraph" | "heading1" | "heading2" | "heading3" | "bulletListItem" | "numberedListItem" | "checkListItem"
  | "quote" | "codeBlock" | "divider" | "table" | "toggleListItem" | "image" | "video" | "audio" | "file"

export type NoteBlockTypeGroup = "text" | "structure" | "media"

export type NoteBlockType = {
  id: NoteBlockTypeId
  /** Sentence-case label shown in every menu. */
  title: string
  /** BlockNote block `type` and the props that distinguish this entry (e.g. heading level). */
  block: { type: string; props?: Record<string, unknown> }
  group: NoteBlockTypeGroup
  /** Extra search terms (the title always matches). */
  aliases: readonly string[]
  /** Markdown trigger typed at the start of a line, shown as the primary hint. */
  markdown?: string
  /** ProseMirror chord, rendered with formatShortcut(). */
  shortcut?: string
  /** Offered by Turn into (selection bar) and the Block menu grid. */
  turnInto: boolean
}

/**
 * Featured order. Rare types (H4–H6, toggle headings, emoji) are not listed here but stay
 * reachable by searching the Insert menu, which merges BlockNote's full default list after these.
 */
export const NOTE_BLOCK_TYPES: readonly NoteBlockType[] = [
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
  { id: "file", title: "File", block: { type: "file" }, group: "media", aliases: ["attachment", "upload", "pdf"], turnInto: false },
]

/** The catalog entry that describes a block (heading level aware), if any. */
export function blockTypeOf(block: { type: string; props?: Record<string, unknown> }): NoteBlockType | undefined {
  return NOTE_BLOCK_TYPES.find(entry => entry.block.type === block.type
    && (entry.block.props?.level === undefined || entry.block.props.level === block.props?.level))
}

/** Case-insensitive match on title and aliases (prefix match per word), for menus that filter. */
export function matchesBlockType(entry: NoteBlockType, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [entry.title, ...entry.aliases].some(term => term.toLowerCase().split(/\s+/).some(word => word.startsWith(q))
    || term.toLowerCase().startsWith(q))
}

// ---------------------------------------------------------------------------------------------
// AI vocabulary (one verb, explicit scope)
// ---------------------------------------------------------------------------------------------

export const AI_LABELS = {
  note: "Format note",
  noteBusy: "Formatting note…",
  noteTooltip: "Format with AI",
  selection: "Format",
  selectionLong: "Format selection",
  selectionBusy: "Formatting selection…",
  selectionUnavailable: "Nothing to format",
  insert: "Format note with AI",
  voiceAuto: "Format after dictation",
} as const

export const NOTE_SHORTCUTS = {
  formatNote: "Mod-Shift-Enter",
  formatSelection: "Mod-Shift-f",
  blockMenu: "Mod-/",
  moveUp: "Mod-Shift-ArrowUp",
  moveDown: "Mod-Shift-ArrowDown",
  duplicate: "Mod-d",
  toggleCheck: "Mod-Enter",
  link: "Mod-k",
  comment: "Mod-Alt-m",
  undo: "Mod-z",
} as const

// ---------------------------------------------------------------------------------------------
// Icons & motion
// ---------------------------------------------------------------------------------------------

export const NOTE_ICON_SIZE = 16
/** Intentional compact icon size for dense inline chevrons and badges (16px stays standard for all controls). */
export const NOTE_ICON_COMPACT = 14
/** Intentional micro icon size for table handle grips, extend `+` buttons, and inline submenu carets. */
export const NOTE_ICON_MICRO = 12
export const NOTE_ICON_STROKE = 1.75

export interface AiCommandState {
  visible: boolean
  enabled: boolean
  busy: boolean
}

/** Canonical AI command availability shared by discovery, execution, tooltips, and busy indicators. */
export function getAiCommandState(params: {
  actions?: { ai?: boolean; editable?: boolean; busy?: boolean } | null
  eligible?: boolean
}): AiCommandState {
  const visible = Boolean(params.actions?.ai && params.actions?.editable)
  const busy = Boolean(params.actions?.busy)
  const eligible = params.eligible ?? true
  return {
    visible,
    enabled: visible && !busy && eligible,
    busy,
  }
}

/** Millisecond mirrors of the `--one-dur-*` tokens in editor.css. Keep in sync. */
export const MOTION = {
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
  easeStandard: "cubic-bezier(.2, 0, 0, 1)",
} as const

export type FloatingMotionKind = "affordance" | "toolbar" | "menu"

/**
 * `useTransitionStylesProps` for BlockNote controllers. Affordances (side menu, AI suggestion,
 * table handles) fade 120ms in / 80ms out; toolbars add a .98 scale (dropped under reduced
 * motion); menus open instantly and fade out over 150ms (--one-dur-exit, capped at 120ms
 * under reduced motion). Closing clones never take the pointer.
 */
export function floatingTransition(
  kind: FloatingMotionKind,
  reduced = prefersReducedMotion(),
): NonNullable<FloatingUIOptions["useTransitionStylesProps"]> {
  const scale = kind === "toolbar" && !reduced ? { scale: "0.98" } : {}
  const baseClose = kind === "menu" ? MOTION.exit : MOTION.out
  const closeDuration = reduced ? Math.min(baseClose, MOTION.out) : baseClose
  return {
    duration: { open: kind === "menu" ? MOTION.instant : MOTION.in, close: closeDuration },
    initial: { opacity: 0, ...scale },
    open: { opacity: 1, ...(kind === "toolbar" && !reduced ? { scale: "1" } : {}) },
    close: { opacity: 0, pointerEvents: "none", ...scale },
  }
}
