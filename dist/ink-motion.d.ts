/** Every row has the same vertical clock. No horizontal or type-size interpolation. */
export declare function inkGlide(ms: number): number;
/** Signed lead encodes reading order. Even on a long heading the hairline leads by at most one short word. */
export declare function inkLineTiming(distance: number, width: number, heading: boolean, rtl: boolean): {
    start: number;
    span: number;
    lead: number;
};
/**
 * Resolves any CSS color (`oklch()`, `lab()`, `color(display-p3 ...)`, `rgb()`, `hsl()`, hex) to
 * normalized sRGB `[0..1, 0..1, 0..1]` for the WebGL2 ink uniform. Falls back to theme ink when
 * no 2D canvas is available (e.g. headless DOM tests) and the input is not `rgb()`/`rgba()`.
 */
export declare function resolveInkRgb(doc: Pick<Document, "createElement"> | null | undefined, color: string, dark: boolean): [number, number, number];
/** A page-locked offset is the only source of variation. It cannot alter timing or reach. */
export declare function inkMaterial(seed: number): {
    offset: readonly [number, number];
    headingReach: number;
    bodyReach: number;
    bend: number;
};
