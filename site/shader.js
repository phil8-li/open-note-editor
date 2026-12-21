// Original MIT GLSL ES 1.00 fragment shaders for Open Note Editor.
// Copyright (c) 2026 Haoyang (Phil) Li. MIT License.
//
// Two companion shaders on the same ruled-light ink strata geometry:
// 1. HERO_INK_STRATA_FRAG — calm architectural diagonal light ribs with a subtle
//    harmonic baseline rule and traveling sheen behind the headerless hero.
// 2. FOOTER_STRATA_SPOTLIGHT_FRAG — pointer-lit strata spotlight behind the
//    closing stage, subtly adapting its harmonic texture to the 3 canonical
//    formatting transition modes (0 = siri-wave, 1 = gemini, 2 = blueprint).

export const HERO_INK_STRATA_FRAG = `
precision highp float;

varying vec2 v_uv;

uniform vec2 u_resolution;
uniform float u_time;
uniform vec2 u_pointer;
uniform vec3 u_colorA;
uniform vec3 u_colorB;
uniform vec3 u_bg;
uniform float u_intensity;
uniform float u_isDark;
uniform float u_mode;
uniform float u_angle;
uniform float u_pitch;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 res = max(u_resolution, vec2(1.0));
  vec2 uv = gl_FragCoord.xy / res;
  float aspect = res.x / res.y;
  vec2 centered = (uv - 0.5) * vec2(aspect, 1.0);

  float ca = cos(u_angle);
  float sa = sin(u_angle);
  vec2 rot = vec2(centered.x * ca - centered.y * sa, centered.x * sa + centered.y * ca);

  // Subtle curved drift across the ruled strata to avoid rigid flat stripes.
  float drift = sin(rot.y * 2.1 - u_time * 0.16) * 0.035;
  float ribCoord = (rot.x + drift) * u_pitch;
  float cell = fract(ribCoord);

  // Asymmetric bevel profile: crisp illuminated edge tapering smoothly into ink.
  float rise = smoothstep(0.0, 0.22, cell);
  float fall = 1.0 - smoothstep(0.28, 0.96, cell);
  float rib = pow(clamp(rise * fall * 1.45, 0.0, 1.0), 1.35);
  float edgeGlow = exp(-pow((cell - 0.19) * 11.0, 2.0));

  // Fine secondary ruled hairline suggesting editorial baseline geometry.
  float ruleCoord = (rot.y * u_pitch * 1.6) + 0.25;
  float ruleDist = abs(fract(ruleCoord) - 0.5);
  float hairline = (1.0 - smoothstep(0.0, 0.022, ruleDist)) * 0.07;

  // Soft overhead dome centered slightly above the headline.
  vec2 focus = vec2(0.5 + (u_pointer.x - 0.5) * 0.08, 0.68);
  vec2 d = (uv - focus) * vec2(aspect * 0.72, 1.15);
  float dome = exp(-dot(d, d) * 1.35);

  // Slow traveling harmonic sheen across the ribs.
  float wave = 0.5 + 0.5 * sin(rot.x * 3.4 - rot.y * 1.5 - u_time * 0.28);
  float sheen = mix(0.68, 1.18, smoothstep(0.0, 1.0, wave));

  // Gentle side vignette so outer viewport margins breathe into pure ground.
  float horiz = 1.0 - smoothstep(0.32, 0.95, abs(uv.x - 0.5) * 1.85);
  float energy = (rib * 0.78 + edgeGlow * 0.34 + hairline * dome) * dome * sheen * mix(0.45, 1.0, horiz);

  vec3 tint = mix(u_colorA, u_colorB, clamp(edgeGlow * 0.65 + wave * 0.32, 0.0, 1.0));
  vec3 col = u_bg + tint * (energy * u_intensity);

  // Subtle dither grain to eliminate 8-bit dark banding.
  float grain = (hash21(gl_FragCoord.xy + fract(u_time) * 17.0) - 0.5) * 0.018;
  col = clamp(col + grain, 0.0, 1.0);

  gl_FragColor = vec4(col, 1.0);
}
`;

export const FOOTER_STRATA_SPOTLIGHT_FRAG = `
precision highp float;

varying vec2 v_uv;

uniform vec2 u_resolution;
uniform float u_time;
uniform vec2 u_pointer;
uniform vec3 u_colorA;
uniform vec3 u_colorB;
uniform vec3 u_bg;
uniform float u_intensity;
uniform float u_isDark;
uniform float u_mode;
uniform float u_angle;
uniform float u_pitch;

float hash21(vec2 p) {
  p = fract(p * vec2(211.73, 389.17));
  p += dot(p, p + 31.19);
  return fract(p.x * p.y);
}

void main() {
  vec2 res = max(u_resolution, vec2(1.0));
  vec2 uv = gl_FragCoord.xy / res;
  float aspect = res.x / res.y;
  vec2 centered = (uv - 0.5) * vec2(aspect, 1.0);

  float isGemini = 1.0 - smoothstep(0.15, 0.85, abs(u_mode - 1.0));
  float isBlueprint = 1.0 - smoothstep(0.15, 0.85, abs(u_mode - 2.0));
  float isWave = clamp(1.0 - isGemini - isBlueprint, 0.0, 1.0);

  float tilt = u_angle + isGemini * 0.08 - isBlueprint * 0.06;
  float ca = cos(tilt);
  float sa = sin(tilt);
  vec2 rot = vec2(centered.x * ca - centered.y * sa, centered.x * sa + centered.y * ca);

  // Mode-responsive warp: smooth harmonic ripple (0), taut shimmer (1), crisp draft (2).
  float ripple = sin(rot.y * 3.2 - u_time * 0.34) * 0.048 * isWave
               + sin((rot.x + rot.y) * 2.2 - u_time * 0.24) * 0.018 * isGemini;
  float ribCoord = (rot.x + ripple) * (u_pitch * 1.05);
  float cell = fract(ribCoord);

  float rise = smoothstep(0.0, 0.18, cell);
  float fall = 1.0 - smoothstep(0.24, 0.94, cell);
  float rib = pow(clamp(rise * fall * 1.55, 0.0, 1.0), 1.18);
  float crest = exp(-pow((cell - 0.16) * 13.0, 2.0));

  // Optional drafting cross-rule highlighted in Blueprint mode (u_mode == 2).
  float crossDist = abs(fract(rot.y * u_pitch * 1.45) - 0.5);
  float draftLine = (1.0 - smoothstep(0.0, 0.026, crossDist)) * (0.04 + 0.22 * isBlueprint);

  // Luminous diagonal shimmer band emphasized in Gemini mode (u_mode == 1).
  float sweepPos = fract(u_time * 0.065) * 2.4 - 1.2;
  float shimmer = exp(-pow((rot.x - sweepPos) * 3.4, 2.0)) * (0.08 + 0.28 * isGemini);

  // Pointer-tracking spotlight clamped comfortably above the bottom link row.
  vec2 spotTarget = vec2(
    clamp(u_pointer.x, 0.24, 0.76),
    clamp(u_pointer.y, 0.48, 0.78)
  );
  vec2 dSpot = (uv - spotTarget) * vec2(aspect * 0.88, 1.05);
  float spot = exp(-dot(dSpot, dSpot) * 2.15);

  // Anchored gentle center wash so the stage remains composed at rest.
  vec2 dCenter = (uv - vec2(0.5, 0.56)) * vec2(aspect * 0.72, 1.0);
  float ambient = exp(-dot(dCenter, dCenter) * 1.45) * 0.44;

  // Gently soften lower band energy behind the footer copy and link columns.
  float bandGuard = mix(0.26, 1.0, smoothstep(0.08, 0.42, uv.y));
  float lightField = clamp(ambient + spot * 0.90, 0.0, 1.22) * bandGuard;
  float sideFade = 1.0 - smoothstep(0.36, 0.98, abs(uv.x - 0.5) * 1.92);
  float energy = (rib * 0.72 + crest * 0.54 + draftLine + shimmer * rib) * lightField * mix(0.26, 1.0, sideFade);

  // Keep hue strictly tied to the active accent pair (zero extraneous neon cast).
  float highlightMix = clamp(crest * 0.7 + spot * 0.35 + shimmer * 0.4, 0.0, 1.0);
  vec3 tint = mix(u_colorA, u_colorB, highlightMix);
  vec3 col = u_bg + tint * (energy * u_intensity);

  float grain = (hash21(gl_FragCoord.xy + fract(u_time) * 23.0) - 0.5) * 0.022;
  col = clamp(col + grain, 0.0, 1.0);

  gl_FragColor = vec4(col, 1.0);
}
`;
