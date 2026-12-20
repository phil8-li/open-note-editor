import type { BlockNoteEditor } from "@blocknote/core";
import type { FloatingUIOptions } from "@blocknote/react";
import { type FloatingMotionKind } from "./editor-ui.ts";
/** Reactive `prefers-reduced-motion` hook subscribing to OS/media-query changes. */
export declare function usePrefersReducedMotion(): boolean;
/** Reactive `useTransitionStylesProps` for BlockNote controllers honoring reduced-motion changes. */
export declare function useFloatingTransition(kind: FloatingMotionKind): NonNullable<FloatingUIOptions["useTransitionStylesProps"]>;
export type RectBox = {
    x: number;
    y: number;
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
};
export declare function intersectRects(a: RectBox, b: RectBox): RectBox;
export declare function getViewportRect(padding?: number): RectBox;
/**
 * Computes the safe boundary rectangle in viewport coordinates for any floating surface belonging
 * to `editor`: intersects visual viewport, `.one-body` (and any scrolling/clipping ancestors),
 * and pushes `top` below any visible `.one-toolbar` so menus/toolbars never collide with sticky chrome.
 */
export declare function getEditorSafeBoundaryRect(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
padding?: number): RectBox | undefined;
/**
 * Shared Floating UI middleware array: configurable main-axis offset, vertical flip within the
 * safe editor boundary + viewport (never overlapping sticky `.one-toolbar`), and both-axis shift
 * inside the safe boundary and visual viewport.
 */
export declare function noteToolbarMiddleware(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
distance?: number, padding?: number, options?: {
    maxBlockVar?: string;
    minHeight?: number;
}): NonNullable<NonNullable<FloatingUIOptions["useFloatingOptions"]>["middleware"]>;
/**
 * Floating UI middleware for the insert/slash menu: 6px offset, bottom-start preference with
 * vertical flip inside safe editor boundary (never overlapping `.one-toolbar`), `--one-slash-max-h`
 * height cap calculated in viewport coordinates BEFORE top-alignment correction, and 8px shift.
 */
export declare function noteSlashMiddleware(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
distance?: number, padding?: number): NonNullable<NonNullable<FloatingUIOptions["useFloatingOptions"]>["middleware"]>;
/** Compute fixed-viewport position for a right-anchored menu (or reference-rect popover) within safe bounds. */
export declare function clampMenuViewportPosition(params: {
    anchorRect: {
        left: number;
        top: number;
        bottom: number;
        right: number;
    };
    menuWidth: number;
    menuHeight: number;
    safe: RectBox;
    placement?: "bottom-start" | "right-start";
    gap?: number;
}): {
    left: number;
    top: number;
    maxHeight: number;
    placement: "bottom-start" | "right-start" | "top-start";
};
