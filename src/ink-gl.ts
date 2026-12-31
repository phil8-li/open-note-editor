import { INK_HOLD_CHANGED_MS, INK_HOLD_SAME_MS } from "./motion-spec.ts"
import { inkGlide, inkMaterial } from "./ink-motion.ts"
import type { ContentRect } from "./content-transform.ts"
import { inkFragment, inkVertex } from "./ink-shader.ts"
import type { Pair } from "./ink-capture.ts"

export function inkGl(layer: HTMLElement, frame: ContentRect, dpr: number, rows: Pair[], height: number, masks: HTMLCanvasElement[],
  rgb: number[], dark: boolean, gain: number, seed: number, forced: boolean, lost: () => void) {
  const canvas = layer.ownerDocument.createElement("canvas")
  const { x, y, w, h } = frame
  canvas.width = Math.ceil(w * dpr)
  canvas.height = Math.ceil(h * dpr)
  Object.assign(canvas.style, { position: "absolute", left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, maxWidth: "none" })
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: !forced })
  if (!gl) return
  const program = gl.createProgram()
  const buffer = gl.createBuffer()
  const textures: WebGLTexture[] = []
  function dispose() {
    canvas.removeEventListener("webglcontextlost", lost)
    gl!.useProgram(null)
    for (const t of textures) gl!.deleteTexture(t)
    gl!.deleteBuffer(buffer)
    gl!.deleteProgram(program)
    gl!.getExtension("WEBGL_lose_context")?.loseContext()
    canvas.remove()
  }
  try {
    if (!buffer || !program) throw new Error("WebGL resources unavailable")
    for (const [type, text] of [[gl.VERTEX_SHADER, inkVertex], [gl.FRAGMENT_SHADER, inkFragment]] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, text)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || "Cannot link shader")
    gl.useProgram(program)
    const u = (name: string) => gl.getUniformLocation(program, name)
    masks.forEach((mask, i) => {
      const tex = gl.createTexture()!
      textures.push(tex)
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask)
      gl.uniform1i(u(i ? "after" : "before"), i)
    })
    // Every line has a padded strip in each atlas, on the same centerline.
    // No source pixel can be cut by the band of the new line above or below.
    const data = rows.flatMap(({ a, b, start, span, lead, strength, to, from, same, center }) => {
      const m = to?.marker
      const bullet = m && !from?.marker && m.kind === "bullet"
        ? [m.rect.x + m.rect.w / 2, m.rect.y + m.rect.h / 2 - b.y - b.h / 2, 1] : [0, 0, 0]
      return [a.y + a.h / 2, b.y + b.h / 2, center, Math.max(a.h, b.h) / 2 + 6,
      b.x, b.y, b.w, b.h, start, span, strength, lead, ...bullet, same ? INK_HOLD_SAME_MS : INK_HOLD_CHANGED_MS]
    })
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW)
    for (let i = 0; i < 4; ++i) {
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 64, i * 16)
      gl.vertexAttribDivisor(i, 1)
      gl.enableVertexAttribArray(i)
    }
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.uniform4f(u("frame"), x, y, w, h)
    gl.uniform2f(u("atlas"), height, dpr)
    const material = inkMaterial(seed)
    gl.uniform2f(u("offset"), ...material.offset)
    gl.uniform3f(u("material"), material.headingReach, material.bodyReach, material.bend)
    gl.uniform1f(u("gain"), gain)
    gl.uniform1f(u("darkness"), +dark)
    gl.uniform3fv(u("ink"), rgb)
    const time = u("time"), glide = u("glide")
    canvas.addEventListener("webglcontextlost", lost)
    layer.appendChild(canvas)
    return {
      dispose, paint(ms: number) {
        gl.uniform1f(time, ms)
        gl.uniform1f(glide, inkGlide(ms))
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, rows.length)
      }
    }
  } catch (error) {
    dispose()
    throw error
  }
}
