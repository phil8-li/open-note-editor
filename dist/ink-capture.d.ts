import { type ContentExtraction, type ContentRect, type MarkerUnit, type WordUnit } from "./content-transform.ts";
export type Line = {
    words: WordUnit[];
    box: ContentRect;
    marker?: MarkerUnit;
};
export type Pair = {
    from?: Line;
    to?: Line;
    a: ContentRect;
    b: ContentRect;
    id: string;
    newHeading: boolean;
    strength: number;
    rtl: boolean;
    start: number;
    span: number;
    lead: number;
    same: boolean;
    center: number;
};
export declare function pairLines(before: ContentExtraction, after: ContentExtraction): Pair[];
/** One transparent mask per state. All coordinates are page points, even on 3×. */
export declare function capture(doc: Document, rows: Pair[], dpr: number, frame: ContentRect, height: number, side: "from" | "to"): CanvasRenderingContext2D;
