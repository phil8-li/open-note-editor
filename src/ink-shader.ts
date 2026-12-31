import * as S from "./motion-spec.ts"

// Keep integral constants valid in float-only GLSL expressions.
const f = (n: number) => Number.isInteger(n) ? `${n}.0` : String(n)

// One padded strip per line. Preserve x and type size while the paired rows
// make room for the changed layout with the same monotone vertical glide.
export const inkVertex = `#version 300 es
precision highp float;
layout(location=0) in vec4 band;
layout(location=1) in vec4 bounds;
layout(location=2) in vec4 timing;
layout(location=3) in vec4 bullet;
uniform vec4 frame;
uniform vec2 atlas;
uniform float glide;
out vec2 page;
out vec2 maskPt;
flat out vec4 row;
flat out vec4 marker;
flat out vec4 dest;
void main(){
  vec2 corner = vec2(float(gl_VertexID & 1),float(gl_VertexID >> 1));
  float center = roundEven(mix(band.x, band.y, glide)*atlas.y)/atlas.y;
  float dy = mix(-band.w, band.w, corner.y);
  page = vec2(frame.x + corner.x*frame.z, center + dy);
  maskPt = vec2(page.x - frame.x, band.z + dy);
  row = timing;
  marker = bullet;
  dest = vec4(bounds.x, center - bounds.w*.5, bounds.zw);
  marker.y += center;
  gl_Position = vec4(((page-frame.xy)/frame.zw*2.-1.)*vec2(1.,-1.),0.,1.);
}`

export const inkFragment = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D before;
uniform sampler2D after;
uniform vec4 frame;
uniform vec2 atlas;
in vec2 maskPt;
uniform vec2 offset;
uniform vec3 ink;
uniform vec3 material;
uniform float time;
uniform float gain;
uniform float darkness;
in vec2 page;
flat in vec4 dest;
flat in vec4 marker;
flat in vec4 row;
out vec4 result;
float grain(vec2 p){
  uvec2 cell = uvec2(ivec2(floor(p + offset)));
  uint v = cell.x * ${S.MOTION_HASH_MUL_X}u ^ cell.y * ${S.MOTION_HASH_MUL_Y}u;
  v = (v ^ (v >> 16u))*${S.MOTION_HASH_MIX}u;
  return float((v ^ (v >> 13u)) & ${S.MOTION_HASH_MASK}u)/${f(S.MOTION_HASH_MASK)};
}
float noise(vec2 p){
  vec2 f = smoothstep(vec2(0.),vec2(1.),fract(p));
  vec2 b = floor(p);
  return mix(mix(grain(b),grain(b+vec2(1.,0.)),f.x),mix(grain(b+vec2(0.,1.)),grain(b+1.),f.x),f.y);
}
float coverage(vec2 p){return texture(after,p/vec2(frame.z,atlas.x)).a;}
void main(){
  vec2 local = page - dest.xy;
  vec2 uv = maskPt;
  float distance = row.w < 0. ? dest.z-local.x : local.x;
  float x = clamp(distance/dest.z,0.,1.);
  float sweep = time - row.x - x*row.y;
  float a;
  if(sweep < ${f(S.INK_SWEEP_BEFORE_MS)}) a=texture(before,uv/vec2(frame.z,atlas.x)).a;
  else if(sweep > ${f(S.INK_SWEEP_AFTER_MS)}) a=coverage(uv);
  else {
    bool heading = row.z == 1.;
    bool drop = marker.z>0. && local.x< -1.;
    float amount = drop ? ${f(S.INK_DROP_AMOUNT)} : row.z;
    float f = grain(page*vec2(${f(S.INK_GRAIN_SCALE_X)},${f(S.INK_GRAIN_SCALE_Y)}));
    float pool = noise(page*vec2(${f(S.INK_POOL_SCALE_X)},${f(S.INK_POOL_SCALE_Y)}));
    float ripple = noise(page*${f(S.INK_RIPPLE_SCALE)})-.5;
    float age = sweep - (${f(S.INK_RIPPLE_AMP)}*ripple + ${f(S.INK_POOL_AMP)}*(pool-.5));
    float lift = smoothstep(${f(S.INK_LIFT_IN_START)},${f(S.INK_LIFT_IN_END)},age)*(1.-smoothstep(${f(S.INK_LIFT_OUT_START)},${f(S.INK_LIFT_OUT_END)},age));
    float wet = smoothstep(${f(S.INK_WET_IN_START)},${f(S.INK_WET_IN_END)},age)*(1.-smoothstep(${f(S.INK_WET_OUT_START)},${f(S.INK_WET_OUT_END)},age));
    vec2 delta = vec2(0.,material.z*amount*gain*(wet-${f(S.INK_LIFT_BEND_RATIO)}*lift));
    float oldInk = texture(before,(uv+delta)/vec2(frame.z,atlas.x)).a;
    float dry = smoothstep(${f(S.INK_DRY_EDGE_0)},${f(S.INK_DRY_EDGE_1)},
      ${f(S.INK_DRY_GRAIN_WEIGHT)}*grain(page*vec2(${f(S.INK_DRY_GRAIN_SCALE_X)},${f(S.INK_DRY_GRAIN_SCALE_Y)}))+${f(S.INK_DRY_FINE_WEIGHT)}*f);
    oldInk *= 1. - lift*amount*(${f(S.INK_DRY_BASE)}+${f(S.INK_DRY_GAIN)}*dry);
    // A thin medial stroke, then bounded capillary dilation. Keep narrow
    // stems continuous. No pigment survives outside the wet silhouette.
    vec2 p = uv + delta;
    float c = coverage(p);
    float pinch = 1.-smoothstep(${f(S.INK_PINCH_START)},${f(S.INK_PINCH_END)},age);
    float reach = (heading ? material.x : material.y)*mix(${f(S.INK_REACH_MIN)},${f(S.INK_REACH_MAX)},
      ${f(S.INK_REACH_FINE_WEIGHT)}*f+${f(S.INK_REACH_POOL_WEIGHT)}*pool)*mix(1.,${f(S.INK_REACH_DARK_SCALE)},darkness);
    vec2 r = vec2(mix(reach,heading ? ${f(S.INK_PINCH_HEADING_RADIUS)} : ${f(S.INK_PINCH_BODY_RADIUS)},pinch),0.);
    vec4 taps=vec4(coverage(p+r),coverage(p-r),coverage(p+r.yx),coverage(p-r.yx));
    float inner = min(min(taps.x,taps.y),min(taps.z,taps.w));
    float outer = max(max(taps.x,taps.y),max(taps.z,taps.w));
    float core = mix(c,inner,pinch*amount*${f(S.INK_PINCH_STRENGTH)});
    float ring = (outer-c)*mix(${f(S.INK_RING_MIN)},${f(S.INK_RING_MAX)},pool)*wet*amount*gain;
    float fresh = core*(1.-wet*amount*(${f(S.INK_INTERIOR_LIGHTEN_BASE)}+${f(S.INK_INTERIOR_LIGHTEN_DRY)}*dry)) + ring;
    float cross = age + ${f(S.INK_CROSS_GRAIN_AMP)}*(f-.5);
    float hold = marker.w;
    a = oldInk*(1.-smoothstep(-${f(S.INK_CROSS_EDGE_MS)},hold,cross)) + fresh*smoothstep(-hold,${f(S.INK_CROSS_EDGE_MS)},cross);
    if(hold == ${f(S.INK_HOLD_SAME_MS)}) a = c + ring;
    if(drop){
      float d = length(page-marker.xy);
      float ball = (1.-smoothstep(${f(S.INK_DROP_RADIUS_INNER)},${f(S.INK_DROP_RADIUS_OUTER)},d))*smoothstep(${f(S.INK_DROP_IN_START)},${f(S.INK_DROP_IN_END)},age)*(1.-smoothstep(${f(S.INK_DROP_OUT_START)},${f(S.INK_DROP_OUT_END)},age));
      a = max(a,ball);
    }
    if(heading && local.x>=0. && local.x<dest.z){
      float hair = smoothstep(-abs(row.w),1.-abs(row.w),sweep)*(1.-smoothstep(${f(S.INK_HAIR_OUT_START)},${f(S.INK_HAIR_OUT_END)},sweep));
      float edge = 1.-smoothstep(${f(S.INK_HAIR_EDGE_INNER)},${f(S.INK_HAIR_EDGE_OUTER)},abs(dest.w - .5 - local.y));
      a=max(a,hair*edge*(${f(S.INK_HAIR_ALPHA_BASE)}+${f(S.INK_HAIR_ALPHA_GRAIN)}*f));
    }
  }
  a=clamp(a,0.,1.);
  result=vec4(ink*a,a);
}`
