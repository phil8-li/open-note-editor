import type { FormatTransitionHandle, FormatTransitionRunOptions, FormatTransitionStyle } from "./format-transition.ts";
type Options = Omit<FormatTransitionRunOptions, "onPhaseChange">;
export declare let ink: typeof import("./ink-transition.ts") | undefined;
export declare let siriWave: typeof import("./siri-wave-transition.ts") | undefined;
export declare let buildInertEditorShell: typeof import("./inert-editor-shell.ts").buildInertEditorShell;
export declare function loadTransition(style: FormatTransitionStyle): Promise<void>;
export declare function transitionReady(style: FormatTransitionStyle): boolean;
export declare function runLoadedTransition(style: FormatTransitionStyle, options: Options): FormatTransitionHandle;
export {};
