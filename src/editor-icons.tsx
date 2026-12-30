"use client"

/**
 * Editor glyphs that the Open Icon Library does not ship, drawn on the same 24-unit, round-cap,
 * stroke grid (Lucide geometry) so they sit beside library icons at one weight. Every editor
 * control renders icons at NOTE_ICON_SIZE (16px) with NOTE_ICON_STROKE (1.75).
 */
import { Code2, FileIcon, Image, Minus, Music2, Table2Icon } from "@phil8-li/open-icon-library/react"
import { createElement, forwardRef, type ForwardRefExoticComponent, type RefAttributes, type SVGProps } from "react"
import { NOTE_ICON_SIZE, NOTE_ICON_STROKE, type NoteBlockTypeId } from "./editor-ui.ts"

export type NoteIconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & { size?: number | string }
export type NoteIcon = ForwardRefExoticComponent<NoteIconProps & RefAttributes<SVGSVGElement>>

type Shape = ["path", { d: string }] | ["circle", { cx: number; cy: number; r: number }] | ["rect", { x: number; y: number; width: number; height: number; rx: number }]

function noteIcon(name: string, shapes: readonly Shape[], filled = false): NoteIcon {
  const Icon = forwardRef<SVGSVGElement, NoteIconProps>(function NoteGlyph({ size = NOTE_ICON_SIZE, strokeWidth = NOTE_ICON_STROKE, ...props }, ref) {
    const labelled = Object.keys(props).some(key => key.startsWith("aria-") || key === "role")
    return createElement("svg", {
      xmlns: "http://www.w3.org/2000/svg", viewBox: "0 0 24 24", width: size, height: size,
      fill: filled ? "currentColor" : "none", stroke: filled ? "none" : "currentColor", strokeWidth,
      strokeLinecap: "round", strokeLinejoin: "round", "data-icon": name,
      ...(labelled ? {} : { "aria-hidden": true }), ...props, ref,
    }, shapes.map(([tag, attrs], key) => createElement(tag, { ...attrs, key })))
  })
  Icon.displayName = name
  return Icon
}

export const ClearIcon = noteIcon("clear-formatting", [["path", { d: "M4 5h15m-7 0L7 19m8-5 6 6m0-6-6 6" }]])

const H = (tail: string): Shape[] => [["path", { d: "M4 12h8" }], ["path", { d: "M4 18V6" }], ["path", { d: "M12 18V6" }], ["path", { d: tail }]]

/** Six-dot grip, filled so it reads at 16px (the dots are the drag affordance, not strokes). */
export const GripVerticalIcon = noteIcon("grip-vertical", [
  ["circle", { cx: 9, cy: 6, r: 1.5 }], ["circle", { cx: 15, cy: 6, r: 1.5 }],
  ["circle", { cx: 9, cy: 12, r: 1.5 }], ["circle", { cx: 15, cy: 12, r: 1.5 }],
  ["circle", { cx: 9, cy: 18, r: 1.5 }], ["circle", { cx: 15, cy: 18, r: 1.5 }],
], true)
export const TextIcon = noteIcon("text", [["path", { d: "M4 7V4h16v3" }], ["path", { d: "M9 20h6" }], ["path", { d: "M12 4v16" }]])
export const Heading1Icon = noteIcon("heading-1", H("m17 12 3-2v8"))
export const Heading2Icon = noteIcon("heading-2", H("M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1"))
export const Heading3Icon = noteIcon("heading-3", [
  ...H("M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2"), ["path", { d: "M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2" }],
])
export const ListIcon = noteIcon("list", [
  ["path", { d: "M3 6h.01" }], ["path", { d: "M3 12h.01" }], ["path", { d: "M3 18h.01" }],
  ["path", { d: "M8 6h13" }], ["path", { d: "M8 12h13" }], ["path", { d: "M8 18h13" }],
])
export const ListOrderedIcon = noteIcon("list-ordered", [
  ["path", { d: "M10 6h11" }], ["path", { d: "M10 12h11" }], ["path", { d: "M10 18h11" }],
  ["path", { d: "M4 6h1v4" }], ["path", { d: "M4 10h2" }], ["path", { d: "M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" }],
])
export const SquareCheckIcon = noteIcon("square-check", [["rect", { x: 3, y: 3, width: 18, height: 18, rx: 2 }], ["path", { d: "m9 12 2 2 4-4" }]])
export const TextQuoteIcon = noteIcon("text-quote", [["path", { d: "M17 6H3" }], ["path", { d: "M21 12H8" }], ["path", { d: "M21 18H8" }], ["path", { d: "M3 12v6" }]])
export const ToggleListIcon = noteIcon("toggle-list", [["path", { d: "m3 8 3 3-3 3" }], ["path", { d: "M10 6h11" }], ["path", { d: "M10 12h11" }], ["path", { d: "M10 18h11" }]])
export const BoldIcon = noteIcon("bold", [["path", { d: "M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8" }]])
export const ItalicIcon = noteIcon("italic", [["path", { d: "M19 4h-9" }], ["path", { d: "M14 20H5" }], ["path", { d: "M15 4 9 20" }]])
export const UnderlineIcon = noteIcon("underline", [["path", { d: "M6 4v6a6 6 0 0 0 12 0V4" }], ["path", { d: "M4 20h16" }]])
export const StrikethroughIcon = noteIcon("strikethrough", [["path", { d: "M16 4H9a3 3 0 0 0-2.83 4" }], ["path", { d: "M14 12a4 4 0 0 1 0 8H6" }], ["path", { d: "M4 12h16" }]])
export const AlignLeftIcon = noteIcon("align-left", [["path", { d: "M21 6H3" }], ["path", { d: "M15 12H3" }], ["path", { d: "M17 18H3" }]])
export const AlignCenterIcon = noteIcon("align-center", [["path", { d: "M21 6H3" }], ["path", { d: "M17 12H7" }], ["path", { d: "M19 18H5" }]])
export const AlignRightIcon = noteIcon("align-right", [["path", { d: "M21 6H3" }], ["path", { d: "M21 12H9" }], ["path", { d: "M21 18H7" }]])
export const AlignJustifyIcon = noteIcon("align-justify", [["path", { d: "M3 6h18" }], ["path", { d: "M3 12h18" }], ["path", { d: "M3 18h18" }]])
export const ArrowDownIcon = noteIcon("arrow-down", [["path", { d: "M12 5v14" }], ["path", { d: "m19 12-7 7-7-7" }]])
export const VideoIcon = noteIcon("video", [
  ["path", { d: "m16 13 5.2 3.5a.5.5 0 0 0 .8-.4V7.9a.5.5 0 0 0-.8-.4L16 11" }], ["rect", { x: 2, y: 6, width: 14, height: 12, rx: 2 }],
])
/** Text colour ("A" over a baseline). */
export const BaselineIcon = noteIcon("baseline", [["path", { d: "M4 20h16" }], ["path", { d: "m6 16 6-12 6 12" }], ["path", { d: "M8 12h8" }]])
export const IndentIcon = noteIcon("indent", [["path", { d: "m3 8 4 4-4 4" }], ["path", { d: "M21 12H11" }], ["path", { d: "M21 6H11" }], ["path", { d: "M21 18H11" }]])
export const OutdentIcon = noteIcon("outdent", [["path", { d: "m7 8-4 4 4 4" }], ["path", { d: "M21 12H11" }], ["path", { d: "M21 6H11" }], ["path", { d: "M21 18H11" }]])

type IconComponent = NoteIcon | typeof Code2

/** One icon per catalog entry, used by the Insert menu, Turn into and the Block menu grid. */
export const BLOCK_TYPE_ICONS: Record<NoteBlockTypeId, IconComponent> = {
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
  file: FileIcon,
}

// --- Icon -----------------------------------------------------------------------------------

export type MicrophoneIconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & {
  size?: number | string
  absoluteStrokeWidth?: boolean
}

/**
 * Open Icon Library ships `svg/microphone.svg` but no React export, so this wraps the same
 * 24x24 Lucide geometry with the library's stroke rules, so it matches its neighbors.
 */
export function MicrophoneIcon({ size = 24, strokeWidth = 2, absoluteStrokeWidth = false, ...props }: MicrophoneIconProps) {
  const stroke = absoluteStrokeWidth && Number(size) > 0 ? Number(strokeWidth) * 24 / Number(size) : strokeWidth
  const named = Object.keys(props).some(key => key.startsWith("aria-") || key === "role")
  return <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" focusable="false"
    {...(named ? {} : { "aria-hidden": true })} {...props}>
    <path d="M12 19v3" />
    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
    <rect x="9" y="2" width="6" height="13" rx="3" />
  </svg>
}
