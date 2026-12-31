/** The canonical, content-only transition styles, in display order. */
export const FORMAT_TRANSITION_STYLES = ["siri-wave", "gemini", "blueprint", "ink"] as const

export type FormatTransitionStyle = (typeof FORMAT_TRANSITION_STYLES)[number]

/** Same list as `FORMAT_TRANSITION_STYLES` (architecture-contract name). */
export const PRIMARY_FORMAT_TRANSITION_STYLES = FORMAT_TRANSITION_STYLES

export type PrimaryFormatTransitionStyle = FormatTransitionStyle

/** Older style names. Both run the content-only `"siri-wave"` engine. */
export const LEGACY_FORMAT_TRANSITION_STYLES = ["siri", "waves"] as const

export type LegacyFormatTransitionStyle = (typeof LEGACY_FORMAT_TRANSITION_STYLES)[number]

/** What hosts may pass: a canonical style or a legacy alias. */
export type FormatTransitionStyleInput = FormatTransitionStyle | LegacyFormatTransitionStyle

export const DEFAULT_FORMAT_TRANSITION_STYLE: FormatTransitionStyle = "siri-wave"

/**
 * Resolves any style input to a canonical style: `"siri"` and `"waves"` become `"siri-wave"`,
 * and an unknown or missing value falls back to the `"siri-wave"` default.
 */
export function normalizeFormatTransitionStyle(style: unknown): FormatTransitionStyle {
  if (style === "ink" || style === "gemini" || style === "blueprint" || style === "siri-wave") return style
  return DEFAULT_FORMAT_TRANSITION_STYLE
}

/** True when the style runs the Siri Wave engine, which supports press anticipation. */
export function isSiriWaveStyle(style: unknown): boolean {
  return normalizeFormatTransitionStyle(style) === "siri-wave"
}
