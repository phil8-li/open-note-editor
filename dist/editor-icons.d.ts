/**
 * Editor glyphs that the Open Icon Library does not ship, drawn on the same 24-unit, round-cap,
 * stroke grid (Lucide geometry) so they sit beside library icons at one weight. Every editor
 * control renders icons at NOTE_ICON_SIZE (16px) with NOTE_ICON_STROKE (1.75).
 */
import { Code2 } from "@phil8-li/open-icon-library/react";
import { type ForwardRefExoticComponent, type RefAttributes, type SVGProps } from "react";
import { type NoteBlockTypeId } from "./editor-ui.ts";
export type NoteIconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & {
    size?: number | string;
};
export type NoteIcon = ForwardRefExoticComponent<NoteIconProps & RefAttributes<SVGSVGElement>>;
export declare const ClearIcon: NoteIcon;
/** Six-dot grip, filled so it reads at 16px (the dots are the drag affordance, not strokes). */
export declare const GripVerticalIcon: NoteIcon;
export declare const TextIcon: NoteIcon;
export declare const Heading1Icon: NoteIcon;
export declare const Heading2Icon: NoteIcon;
export declare const Heading3Icon: NoteIcon;
export declare const ListIcon: NoteIcon;
export declare const ListOrderedIcon: NoteIcon;
export declare const SquareCheckIcon: NoteIcon;
export declare const TextQuoteIcon: NoteIcon;
export declare const ToggleListIcon: NoteIcon;
export declare const BoldIcon: NoteIcon;
export declare const ItalicIcon: NoteIcon;
export declare const UnderlineIcon: NoteIcon;
export declare const StrikethroughIcon: NoteIcon;
export declare const AlignLeftIcon: NoteIcon;
export declare const AlignCenterIcon: NoteIcon;
export declare const AlignRightIcon: NoteIcon;
export declare const AlignJustifyIcon: NoteIcon;
export declare const ArrowDownIcon: NoteIcon;
export declare const VideoIcon: NoteIcon;
/** Text colour ("A" over a baseline). */
export declare const BaselineIcon: NoteIcon;
export declare const IndentIcon: NoteIcon;
export declare const OutdentIcon: NoteIcon;
type IconComponent = NoteIcon | typeof Code2;
/** One icon per catalog entry, used by the Insert menu, Turn into and the Block menu grid. */
export declare const BLOCK_TYPE_ICONS: Record<NoteBlockTypeId, IconComponent>;
export type MicrophoneIconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & {
    size?: number | string;
    absoluteStrokeWidth?: boolean;
};
/**
 * Open Icon Library ships `svg/microphone.svg` but no React export, so this wraps the same
 * 24x24 Lucide geometry with the library's stroke rules, so it matches its neighbors.
 */
export declare function MicrophoneIcon({ size, strokeWidth, absoluteStrokeWidth, ...props }: MicrophoneIconProps): import("react").JSX.Element;
export {};
