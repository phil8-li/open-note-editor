import type { FormatTransitionOptions, FormatTransitionHandle } from "./format-transition.ts";
import { type SiriWaveAnticipationOptions } from "./siri-wave-transition.ts";
export { INK_DURATION_MS, INK_REDUCED_MOTION_MS, INK_REVERSE_DURATION_MS, INK_PARTICLE_LIMIT } from "./motion-spec.ts";
export type InkOptions = FormatTransitionOptions & {
    seed?: number;
    renderer?: "webgl2" | "dom" | "auto";
};
export type InkHandle = FormatTransitionHandle & {
    durationMs: number;
    renderer: "webgl2" | "dom" | "none" | "crossfade";
};
/** Anticipate a press without changing layout or painting on the paper. */
export declare function startInkAnticipation(options: SiriWaveAnticipationOptions): import("./siri-wave-transition.ts").SiriWaveAnticipationHandle;
export declare function runInkTransform(options: InkOptions): InkHandle;
