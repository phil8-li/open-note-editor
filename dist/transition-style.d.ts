/** The canonical, content-only transition styles, in display order. */
export declare const FORMAT_TRANSITION_STYLES: readonly ["siri-wave", "gemini", "blueprint", "ink"];
export type FormatTransitionStyle = (typeof FORMAT_TRANSITION_STYLES)[number];
/** Same list as `FORMAT_TRANSITION_STYLES` (architecture-contract name). */
export declare const PRIMARY_FORMAT_TRANSITION_STYLES: readonly ["siri-wave", "gemini", "blueprint", "ink"];
export type PrimaryFormatTransitionStyle = FormatTransitionStyle;
/** Older style names. Both run the content-only `"siri-wave"` engine. */
export declare const LEGACY_FORMAT_TRANSITION_STYLES: readonly ["siri", "waves"];
export type LegacyFormatTransitionStyle = (typeof LEGACY_FORMAT_TRANSITION_STYLES)[number];
/** What hosts may pass: a canonical style or a legacy alias. */
export type FormatTransitionStyleInput = FormatTransitionStyle | LegacyFormatTransitionStyle;
export declare const DEFAULT_FORMAT_TRANSITION_STYLE: FormatTransitionStyle;
/**
 * Resolves any style input to a canonical style: `"siri"` and `"waves"` become `"siri-wave"`,
 * and an unknown or missing value falls back to the `"siri-wave"` default.
 */
export declare function normalizeFormatTransitionStyle(style: unknown): FormatTransitionStyle;
/** True when the style runs the Siri Wave engine, which supports press anticipation. */
export declare function isSiriWaveStyle(style: unknown): boolean;
