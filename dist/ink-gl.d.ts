import type { ContentRect } from "./content-transform.ts";
import type { Pair } from "./ink-capture.ts";
export declare function inkGl(layer: HTMLElement, frame: ContentRect, dpr: number, rows: Pair[], height: number, masks: HTMLCanvasElement[], rgb: number[], dark: boolean, gain: number, seed: number, forced: boolean, lost: () => void): {
    dispose: () => void;
    paint(ms: number): void;
} | undefined;
