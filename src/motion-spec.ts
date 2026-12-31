/**
 * Single source of truth for Auto Format transition constants shared across web (TypeScript/GLSL)
 * and native iOS (Swift/Metal).
 *
 * Every constant is a flat, standalone primitive `export const` (never one wrapper object) so
 * bundlers tree-shake unused styles cleanly and `./core` stays under its gzip budget.
 *
 * Run `node scripts/sync-motion-spec.mjs` after editing this file to regenerate:
 *   - `ios/Sources/NotesCore/NoteMotionSpec.generated.swift`
 *   - the generated block inside `ios/Sources/NotesUI/Transitions/NoteMotionShaders.metal`
 *
 * CI enforces parity via `node scripts/sync-motion-spec.mjs --check`.
 * Zero DOM, React, or runtime imports.
 */

// ---------------------------------------------------------------------------
// Shared cross-style limits & interaction timings
// ---------------------------------------------------------------------------

export const MOTION_MAX_DURATION_MS = 1000
export const MOTION_REDUCED_MOTION_MS = 160
export const MOTION_FIRST_FRAME_SKIP_MS = 250
export const MOTION_FIRST_REACTION_MS = 100
export const MOTION_PRESS_RISE_MS = 140
export const MOTION_CAPTURE_MARGIN_PT = 160
export const MOTION_END_DIFF_LIMIT = 2
export const MOTION_READABLE_AT_RATIO = 0.75

// Shared integer-hash noise constants (uint32 bit-mix; no sin() hash, no screen derivatives).
export const MOTION_HASH_MUL_X = 1597334677
export const MOTION_HASH_MUL_Y = 3812015801
export const MOTION_HASH_MIX = 2246822519
export const MOTION_HASH_MASK = 65535

// ---------------------------------------------------------------------------
// Press calibration (log-space EWMA + multi-modal fusion)
// ---------------------------------------------------------------------------

export const PRESS_TYPICAL_RADIUS_PT = 26
export const PRESS_TYPICAL_LENGTH_SEC = 0.11
export const PRESS_SHORTEST_SEC = 0.016
export const PRESS_CLEAN_TAP_MIN_SEC = 0.02
export const PRESS_CLEAN_TAP_MAX_SEC = 0.8
export const PRESS_RADIUS_SPREAD_INIT = 0.28
export const PRESS_LENGTH_SPREAD_INIT = 0.55
export const PRESS_EWMA_ALPHA_MIN = 0.08
export const PRESS_EWMA_ALPHA_OFFSET = 2
export const PRESS_LENGTH_SPREAD_MIN = 0.3
export const PRESS_LENGTH_SPREAD_MAX = 0.8
export const PRESS_RADIUS_SPREAD_MIN = 0.16
export const PRESS_RADIUS_SPREAD_MAX = 0.45
export const PRESS_SQUASH_GAIN = 0.9

// ---------------------------------------------------------------------------
// `ink` style (Brush — 520 ms forward, 440 ms reverse, 0 specks)
// ---------------------------------------------------------------------------

export const INK_DURATION_MS = 520
export const INK_REVERSE_DURATION_MS = 440
export const INK_REDUCED_MOTION_MS = 160
export const INK_PARTICLE_LIMIT = 0
export const INK_MAX_MS = 650
export const INK_FIRST_FRAME_MS = 250
export const INK_PRESS_MS = 140
export const INK_PRESS_RADIUS = 340
export const INK_STROKE = 0.36
export const INK_ENTRY_MS = 0
export const INK_HANDOFF_START = 297
export const INK_HANDOFF_END = 370
export const INK_HANDOFF_POWER = 12
export const INK_FIRST_LINE = 56
export const INK_STAGGER = 126
export const INK_ACCELERATION = 0.34
export const INK_HEADING_SPAN = 78
export const INK_TEXT_SPAN = 37
export const INK_LEAD_PX = 46
export const INK_LEAD_MS = 17
export const INK_HEADING_REACH = 1
export const INK_BODY_REACH = 0.5
export const INK_BEND = 0.43
export const INK_RADIAL_SCALE = 0.56
export const INK_PARAGRAPH = 0.16666666666666666
export const INK_LIST = 0.47
export const INK_PRESSURE_MIN = 0.84
export const INK_PRESSURE_GAIN = 0.26
export const INK_GLIDE_MS = 200
export const INK_GLIDE_POWER = 3
export const INK_NEW_ROW_GLIDE_MIN = 0.9
export const INK_NEW_ROW_MS = 171
export const INK_EXIT_MS = 26
export const INK_EXIT_SPAN_MS = 12

// `ink` fragment shader constants (matching GLSL and Metal 1:1).
export const INK_SWEEP_BEFORE_MS = -62
export const INK_SWEEP_AFTER_MS = 158
export const INK_DROP_AMOUNT = 0.72
export const INK_GRAIN_SCALE_X = 2.3
export const INK_GRAIN_SCALE_Y = 2.9
export const INK_POOL_SCALE_X = 0.22
export const INK_POOL_SCALE_Y = 0.36
export const INK_RIPPLE_SCALE = 0.055
export const INK_RIPPLE_AMP = 7
export const INK_POOL_AMP = 4
export const INK_LIFT_IN_START = -57
export const INK_LIFT_IN_END = -15
export const INK_LIFT_OUT_START = -13
export const INK_LIFT_OUT_END = 0
export const INK_WET_IN_START = 0
export const INK_WET_IN_END = 34
export const INK_WET_OUT_START = 44
export const INK_WET_OUT_END = 148
export const INK_LIFT_BEND_RATIO = 0.48
export const INK_DRY_EDGE_0 = 0.39
export const INK_DRY_EDGE_1 = 0.95
export const INK_DRY_GRAIN_SCALE_X = 0.71
export const INK_DRY_GRAIN_SCALE_Y = 3.3
export const INK_DRY_GRAIN_WEIGHT = 0.6
export const INK_DRY_FINE_WEIGHT = 0.4
export const INK_DRY_BASE = 0.08
export const INK_DRY_GAIN = 0.68
export const INK_PINCH_START = -3
export const INK_PINCH_END = 31
export const INK_PINCH_HEADING_RADIUS = 0.62
export const INK_PINCH_BODY_RADIUS = 0.34
export const INK_PINCH_STRENGTH = 0.61
export const INK_REACH_MIN = 0.45
export const INK_REACH_MAX = 0.98
export const INK_REACH_FINE_WEIGHT = 0.52
export const INK_REACH_POOL_WEIGHT = 0.48
export const INK_REACH_DARK_SCALE = 0.84
export const INK_RING_MIN = 0.18
export const INK_RING_MAX = 0.42
export const INK_INTERIOR_LIGHTEN_BASE = 0.026
export const INK_INTERIOR_LIGHTEN_DRY = 0.09
export const INK_CROSS_GRAIN_AMP = 5
export const INK_CROSS_EDGE_MS = 8
export const INK_HOLD_SAME_MS = 8
export const INK_HOLD_CHANGED_MS = 2
export const INK_DROP_RADIUS_INNER = 0.85
export const INK_DROP_RADIUS_OUTER = 1.5
export const INK_DROP_IN_START = -4
export const INK_DROP_IN_END = 8
export const INK_DROP_OUT_START = 12
export const INK_DROP_OUT_END = 28
export const INK_HAIR_OUT_START = 1
export const INK_HAIR_OUT_END = 12
export const INK_HAIR_EDGE_INNER = 0.18
export const INK_HAIR_EDGE_OUTER = 0.72
export const INK_HAIR_ALPHA_BASE = 0.25
export const INK_HAIR_ALPHA_GRAIN = 0.08

// ---------------------------------------------------------------------------
// `siri-wave` style (default — 980 ms forward, 680 ms reverse)
// ---------------------------------------------------------------------------

export const SIRI_WAVE_SPEC_DURATION_MS = 980
export const SIRI_WAVE_SPEC_REVERSE_DURATION_MS = 680
export const SIRI_WAVE_SPEC_REDUCED_MOTION_MS = 160
export const SIRI_WAVE_FRONT_START = -0.14
export const SIRI_WAVE_FRONT_RANGE = 1.28
export const SIRI_WAVE_FRONT_SPAN = 0.62
export const SIRI_WAVE_FRONT_DELAY = 0.16
export const SIRI_WAVE_FRONT_EASE = 0.55
export const SIRI_WAVE_CREST_WIDTH = 0.1
export const SIRI_WAVE_CREST_PX = 36
export const SIRI_WAVE_CREST_MIN = 0.06
export const SIRI_WAVE_CREST_MAX = 0.14
export const SIRI_WAVE_DOM_CREST_SCALE = 1.5
export const SIRI_WAVE_LEAD_FACTOR = 0.85
export const SIRI_WAVE_TRAIL_FACTOR = 1.5
export const SIRI_WAVE_LAUNCH_LEAD = 1.025
export const SIRI_WAVE_GLIDE_MIN = 0.25
export const SIRI_WAVE_GLIDE_MAX = 2.4
export const SIRI_WAVE_PUSH_PX = 4
export const SIRI_WAVE_LENS_SCALE = 0.02
export const SIRI_WAVE_BLUR_PX = 1.6
export const SIRI_WAVE_DISSOLVE_BLUR_PX = 2.4
export const SIRI_WAVE_REFRACT_PX = 3
export const SIRI_WAVE_ABERRATION = 0.42
export const SIRI_WAVE_ASPECT = 5
export const SIRI_WAVE_WAKE_LEAD = 0.45
export const SIRI_WAVE_WAKE_LENGTH = 0.3
export const SIRI_WAVE_COOL_START = 0.74
export const SIRI_WAVE_COOL_END = 0.92
export const SIRI_WAVE_ENTRY_END = 0.06
export const SIRI_WAVE_HANDOFF_START = 0.75
export const SIRI_WAVE_DONE_START = 0.685
export const SIRI_WAVE_GATE_OPEN = 0.1
export const SIRI_WAVE_GATE_FULL = 0.18
export const SIRI_WAVE_GATE_FADE = 0.66
export const SIRI_WAVE_GATE_CLOSED = 0.75
export const SIRI_WAVE_GLOW_FROM = -0.25
export const SIRI_WAVE_GLOW_TO = 1.25
export const SIRI_WAVE_GLOW_SPAN = 0.22
export const SIRI_WAVE_GLOW_WIDTH = 0.22
export const SIRI_WAVE_GLOW_REST = 0.5
export const SIRI_WAVE_GLOW_PEAK = 0.35
export const SIRI_WAVE_TINT_SRC_LIGHT = 0.5
export const SIRI_WAVE_TINT_SRC_DARK = 0.55
export const SIRI_WAVE_TINT_DST_LIGHT = 0.85
export const SIRI_WAVE_TINT_DST_DARK = 0.8
export const SIRI_WAVE_SHEEN_DARK = 0.38
export const SIRI_WAVE_SHEEN_LIGHT = 0.24
export const SIRI_WAVE_SPEED_MIN = 0.94
export const SIRI_WAVE_SPEED_MAX = 1.06
export const SIRI_WAVE_FIELD_PX = 420
export const SIRI_WAVE_DRIFT_SCALE = 0.35

export const SIRI_WAVE_SPECTRUM_LIGHT_0 = "#555AC2"
export const SIRI_WAVE_SPECTRUM_LIGHT_1 = "#7844BB"
export const SIRI_WAVE_SPECTRUM_LIGHT_2 = "#9742A5"
export const SIRI_WAVE_SPECTRUM_LIGHT_3 = "#B3417B"
export const SIRI_WAVE_SPECTRUM_LIGHT_4 = "#C43E45"
export const SIRI_WAVE_SPECTRUM_LIGHT_5 = "#B26417"

export const SIRI_WAVE_SPECTRUM_DARK_0 = "#8D9FFF"
export const SIRI_WAVE_SPECTRUM_DARK_1 = "#AA6EEE"
export const SIRI_WAVE_SPECTRUM_DARK_2 = "#BC82F3"
export const SIRI_WAVE_SPECTRUM_DARK_3 = "#F5B9EA"
export const SIRI_WAVE_SPECTRUM_DARK_4 = "#FF6778"
export const SIRI_WAVE_SPECTRUM_DARK_5 = "#FFBA71"

// ---------------------------------------------------------------------------
// `blueprint` style (900 ms forward, 640 ms reverse)
// ---------------------------------------------------------------------------

export const BLUEPRINT_SPEC_DURATION_MS = 900
export const BLUEPRINT_SPEC_REVERSE_DURATION_MS = 640
export const BLUEPRINT_SPEC_REDUCED_MOTION_MS = 160
export const BLUEPRINT_SCAN_START = 0
export const BLUEPRINT_SCAN_END = 0.28
export const BLUEPRINT_MORPH_START = 0.22
export const BLUEPRINT_MORPH_END = 0.68
export const BLUEPRINT_RESOLVE_START = 0.6
export const BLUEPRINT_RESOLVE_END = 1
export const BLUEPRINT_SOURCE_FADE_START = 0.1
export const BLUEPRINT_SOURCE_FADE_END = 0.26
export const BLUEPRINT_SOURCE_FADE_POWER = 4
export const BLUEPRINT_REVEAL_START = 0.42
export const BLUEPRINT_SETTLED = 0.75
export const BLUEPRINT_FEATHER_RATIO = 0.18
export const BLUEPRINT_OUTLINE_START_BASE = 0.26
export const BLUEPRINT_OUTLINE_START_STAGGER = 0.075
export const BLUEPRINT_OUTLINE_FADE_IN_SPAN = 0.16
export const BLUEPRINT_OUTLINE_RESOLVE_BASE = 0.47
export const BLUEPRINT_OUTLINE_RESOLVE_STAGGER = 0.11
export const BLUEPRINT_OUTLINE_RESOLVE_SPAN = 0.16
export const BLUEPRINT_WIRE_RESOLVE_BASE = 0.42
export const BLUEPRINT_WIRE_RESOLVE_STAGGER = 0.14
export const BLUEPRINT_WIRE_RESOLVE_SPAN = 0.16
export const BLUEPRINT_WIRE_STROKE_PX = 1.5
export const BLUEPRINT_WIRE_DASH_GAP_PX = 4.8
export const BLUEPRINT_TINT_PEAK = 0.44
export const BLUEPRINT_EASE_DRAW = [0.16, 1, 0.3, 1] as const
export const BLUEPRINT_EASE_MORPH = [0.25, 0.9, 0.3, 1] as const
export const BLUEPRINT_EASE_REVEAL = [0.22, 1, 0.36, 1] as const
export const BLUEPRINT_INK_LIGHT = "#1558D6"
export const BLUEPRINT_INK_DARK = "#8AB4F8"

// ---------------------------------------------------------------------------
// `gemini` style (web-only — 920 ms forward, 640 ms reverse)
// ---------------------------------------------------------------------------

export const GEMINI_SPEC_DURATION_MS = 920
export const GEMINI_SPEC_REVERSE_DURATION_MS = 640
export const GEMINI_SPEC_REDUCED_MOTION_MS = 160
export const GEMINI_DIM_INK_LIGHT = "#8291A7"
export const GEMINI_DIM_INK_DARK = "#6C7E98"
export const GEMINI_ARRIVE_INK_LIGHT = "#2865B9"
export const GEMINI_ARRIVE_INK_DARK = "#8AB4F8"
