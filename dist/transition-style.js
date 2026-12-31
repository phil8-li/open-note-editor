// src/transition-style.ts
var FORMAT_TRANSITION_STYLES = ["siri-wave", "gemini", "blueprint", "ink"];
var PRIMARY_FORMAT_TRANSITION_STYLES = FORMAT_TRANSITION_STYLES;
var LEGACY_FORMAT_TRANSITION_STYLES = ["siri", "waves"];
var DEFAULT_FORMAT_TRANSITION_STYLE = "siri-wave";
function normalizeFormatTransitionStyle(style) {
  if (style === "ink" || style === "gemini" || style === "blueprint" || style === "siri-wave") return style;
  return DEFAULT_FORMAT_TRANSITION_STYLE;
}
function isSiriWaveStyle(style) {
  return normalizeFormatTransitionStyle(style) === "siri-wave";
}
export {
  DEFAULT_FORMAT_TRANSITION_STYLE,
  FORMAT_TRANSITION_STYLES,
  LEGACY_FORMAT_TRANSITION_STYLES,
  PRIMARY_FORMAT_TRANSITION_STYLES,
  isSiriWaveStyle,
  normalizeFormatTransitionStyle
};
