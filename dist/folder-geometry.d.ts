/** Reference points, before the phone drawing is scaled to fit its container. */
export declare const folderGeometry: {
    readonly desktop: {
        readonly width: 144;
        readonly height: 112;
        readonly pocketHeight: 80;
        readonly pocketRadius: 30;
        readonly perspective: 400;
        readonly sheetWidth: 96;
        readonly sheetHeight: 76;
        readonly sheetRadius: 18;
    };
    readonly phone: {
        readonly width: 120;
        readonly height: 94;
        readonly pocketHeight: 67;
        readonly pocketRadius: 26;
        readonly perspective: 334;
        readonly sheetWidth: 80;
        readonly sheetHeight: 64;
        readonly sheetRadius: 16;
    };
};
export type FolderGeometry = typeof folderGeometry[keyof typeof folderGeometry];
/** Motion durations in milliseconds. */
export declare const folderMotion: {
    hinge: number;
    lift: number;
    close: number;
    flight: number;
    receipt: number;
    reveal: number;
};
export type FolderMotion = Partial<typeof folderMotion>;
/** Project a bottom hinge onto the art plane; the perspective origin is its center. */
export declare function folderLipY({ height, pocketHeight, perspective }: FolderGeometry, degrees?: number): number;
/** Invert the x coordinate of cubic-bezier(.22, 1, .36, 1) for elapsed time 0..1. */
export declare function flightProgress(elapsed: number): number;
type Rect = {
    x: number;
    y: number;
    width: number;
    height: number;
};
export type FolderDock = {
    progress: number;
    lipY: number;
};
export type FolderFlight = {
    /** Eased fraction; use flightProgress for linear time. */
    progress: number;
    source: Rect;
    /** Current viewport rectangle of the artwork, not the label. */
    target: Rect;
    /** Current projected lip relative to target.y, in display pixels. */
    lipY: number;
    /** Feed the returned sample into the next frame. */
    dock?: FolderDock;
};
/** A card in viewport coordinates. The first docked frame meets the moving lip exactly. */
export declare function folderFlightFrame({ progress: p, source, target, lipY, dock }: FolderFlight): {
    x: number;
    y: number;
    width: number;
    height: number;
    degrees: number;
    dock?: undefined;
} | {
    x: number;
    y: number;
    width: number;
    height: number;
    degrees: number;
    dock: FolderDock;
};
export {};
