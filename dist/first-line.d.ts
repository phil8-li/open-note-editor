/**
 * DOM-measured first-line alignment for floating block affordances (one-design/SPEC.md §4).
 * Computes the vertical center of a block's first line box from live layout rects rather than
 * BlockNote's hard-coded per-type offset table, so alignment holds across any type scale or zoom.
 */
export type FirstLineRect = {
    /** Viewport-relative top edge of the first line (or synthetic anchor). */
    top: number;
    /** Effective line box height so vertical center is `top + height / 2`. */
    height: number;
};
export type FloatingFirstLineMiddlewareState = {
    x: number;
    y: number;
    placement: string;
    /** Already measured by the fixed-position side menu. */
    fixedRect?: DOMRect;
    offsets?: ReturnType<typeof readSideMenuOffsets>;
    elements: {
        reference: unknown;
        floating: HTMLElement;
    };
    rects: {
        reference: {
            x: number;
            y: number;
            width: number;
            height: number;
        };
        floating: {
            width: number;
            height: number;
        };
    };
};
export type FloatingFirstLineMiddleware = {
    name: "oneFirstLine";
    fn: (state: FloatingFirstLineMiddlewareState) => {
        x: number;
        y: number;
    };
};
/** Reads a numeric pixel CSS custom property from an element, returning `fallback` if unset. */
export declare function readCssPx(el: Element | null | undefined, token: string, fallback: number): number;
/** All three properties inherit through the editor. Read them once per opening, not per hover. */
export declare function readSideMenuOffsets(el: Element | null): {
    rtl: boolean;
    baseOffset: number;
    tableExtraOffset: number;
};
/** Finds this block's direct `.bn-block-content`, avoiding nested child blocks in `.bn-block-group`. */
export declare function ownBlockContent(blockEl: Element): Element | null;
/**
 * Measures the first line box `{ top, height }` of any BlockNote block from the live DOM:
 * - Text blocks: `.bn-inline-content` first line box using computed line-height (or inline box when empty).
 * - Code blocks: first line inside `<pre>`.
 * - Tables: first `<tr>` row box.
 * - File / media blocks: file row or caption, otherwise top edge + 12px.
 * - Other blocks (e.g. divider): `<hr>` or content element box.
 */
export declare function measureFirstLine(blockEl: Element): FirstLineRect | null;
/**
 * Computes the mainAxis and crossAxis offsets for the side menu relative to `blockEl`.
 * `crossAxis` aligns the menu's vertical center to the block's first line center.
 */
export declare function computeSideMenuOffset(options: {
    blockEl: Element;
    menuHeight: number;
    blockRect?: DOMRect;
    baseOffset?: number;
    tableExtraOffset?: number;
}): {
    mainAxis: number;
    crossAxis: number;
};
/** Plain Floating UI middleware object (no `@floating-ui/*` runtime dependency). */
export declare function createFirstLineMiddleware(): FloatingFirstLineMiddleware;
