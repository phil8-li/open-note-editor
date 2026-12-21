/**
 * Zero-dependency device posture, virtual keyboard and scroll-minimize helpers for mobile hosts
 * (iPhone 18 Pro, iPhone Duo folded / unfolded). Pure functions carry every rule so they can be
 * unit-tested without a DOM; the React hooks only subscribe to browser signals and call them.
 *
 * Contract with the stylesheet (`./mobile-glass.css`):
 * - `<html data-device-posture="iphone-18-pro | duo-closed | duo-open">` (absent on desktop).
 * - `<html data-virtual-keyboard="open">` plus `--mobile-keyboard-inset: <px>` while a keyboard covers the page.
 * - `--mobile-safe-area-top` / `--mobile-safe-area-bottom` when a preview injects safe areas.
 */
import { type RefObject } from "react";
export type DevicePosture = "iphone-18-pro" | "duo-closed" | "duo-open" | "desktop";
export declare const DEVICE_POSTURES: readonly DevicePosture[];
/** Verified logical viewports and default safe areas (CSS px == iOS pt). */
export declare const DEVICE_GEOMETRY: {
    readonly "iphone-18-pro": {
        readonly width: 402;
        readonly height: 874;
        readonly safeTop: 62;
        readonly safeBottom: 34;
        readonly corner: 62;
    };
    readonly "duo-closed": {
        readonly width: 466;
        readonly height: 678;
        readonly safeTop: 54;
        readonly safeBottom: 24;
        readonly corner: 46;
    };
    readonly "duo-open": {
        readonly width: 890;
        readonly height: 626;
        readonly safeTop: 24;
        readonly safeBottom: 20;
        readonly corner: 32;
        readonly hinge: {
            readonly start: 437;
            readonly end: 453;
        };
    };
};
/** Media queries in detection order (after an explicit `data-device-posture`). */
export declare const POSTURE_QUERIES: readonly (readonly [query: string, posture: DevicePosture])[];
export declare function isDevicePosture(value: unknown): value is DevicePosture;
/**
 * Progressive posture detection: an explicit posture wins, then dual-segment viewports, then the
 * Duo unfolded / folded size classes, then compact phones. Everything else is desktop (untouched).
 */
export declare function detectDevicePosture(env: {
    explicit?: string | null;
    matches: (query: string) => boolean;
}): DevicePosture;
export type PostureParams = {
    posture?: DevicePosture;
    theme?: "light" | "dark";
    /** Safe-area insets in CSS px. */
    safeTop?: number;
    safeBottom?: number;
    /** Simulated keyboard height in CSS px (0 closes it). */
    keyboard?: number;
};
/** Reads `?posture=…&theme=…&sat=…&sab=…&kbd=…`. Returns `{}` when none are present. */
export declare function parsePostureParams(search: string): PostureParams;
/** The minimal element surface the appliers touch (an `HTMLElement` in browsers, a stub in tests). */
export type PostureRoot = {
    dataset: Record<string, string | undefined>;
    style: {
        setProperty: (name: string, value: string) => void;
        removeProperty: (name: string) => unknown;
    };
    classList?: {
        toggle: (token: string, force?: boolean) => unknown;
    };
};
/** Marks posture/keyboard values written by a preview or test so live detection never overrides them. */
export declare function applyPostureParams(params: PostureParams, root: PostureRoot): void;
/** A same-origin `postMessage` from a hardware preview (studio) driving one live instance. */
export type PreviewMessage = PostureParams & {
    type: "one-mobile-preview";
};
export declare function isPreviewMessage(data: unknown): data is PreviewMessage;
/** Reads the posture fields of a preview message, dropping anything malformed. */
export declare function previewParams(message: PreviewMessage): PostureParams;
/** Applies query parameters once, before the first render. A no-op when none are present. */
export declare function hydratePostureFromQuery(win?: (Window & typeof globalThis) | undefined): PostureParams;
/**
 * Keyboard height from the layout viewport and the visual viewport. Small differences (browser
 * toolbars, pinch zoom rounding) stay below `threshold` and never count as a keyboard.
 */
export declare function keyboardInsetFrom(layoutHeight: number, viewport: {
    height: number;
    offsetTop: number;
    scale?: number;
} | null | undefined, threshold?: number): number;
export declare function writeKeyboardInset(root: PostureRoot, inset: number): void;
export type ScrollMinimizeState = {
    minimized: boolean;
    scrolled: boolean;
    anchor: number;
    last: number;
    direction: -1 | 0 | 1;
};
export declare const SCROLL_MINIMIZE_DEFAULTS: {
    readonly down: 40;
    readonly up: 16;
    readonly title: 36;
};
export declare const initialScrollMinimizeState: (top?: number) => ScrollMinimizeState;
/**
 * Bottom-bar minimize rule: scrolling down more than `down` px from where the direction last
 * changed minimizes; scrolling up more than `up` px or reaching the top expands. `scrolled`
 * reports whether the large title has scrolled past `title` px (compact title pill visible).
 */
export declare function nextScrollMinimizeState(state: ScrollMinimizeState, top: number, options?: {
    down?: number;
    up?: number;
    title?: number;
}): ScrollMinimizeState;
/**
 * The current posture, kept on `<html data-device-posture>` for CSS. Re-evaluates on media query
 * changes, resizes and explicit attribute writes (fold / unfold) without remounting anything.
 */
export declare function useDevicePosture(): DevicePosture;
export type VisualKeyboard = {
    inset: number;
    open: boolean;
};
/**
 * Tracks the on-screen keyboard through `visualViewport`, writing `--mobile-keyboard-inset` and
 * `data-virtual-keyboard` on `<html>`. Explicit insets from a preview (`?kbd=` or the studio) win.
 */
export declare function useVisualKeyboard(options?: {
    threshold?: number;
}): VisualKeyboard;
export type ScrollMinimize = {
    minimized: boolean;
    scrolled: boolean;
    expand: () => void;
};
/**
 * Minimizes floating bottom chrome on downward scroll and reveals a compact title once the large
 * title scrolls away. Pass the scrollport, or omit it to follow the document.
 */
export declare function useScrollMinimize(target?: RefObject<HTMLElement | null> | null, options?: {
    down?: number;
    up?: number;
    title?: number;
    enabled?: boolean;
}): ScrollMinimize;
