#!/usr/bin/env node
/**
 * Cross-platform picture comparison test (Section 7):
 * Feeds identical synthetic raw + formatted text RGBA pictures (no font-engine variance) at
 * 12 fixed times × light/dark × 2×/3× scale into:
 *   1. TypeScript CPU reference (`src/motion-reference.ts`) vs Swift `NotesCore.NoteMotionShaderReference`
 *   2. With `--webgl2`: actual headless Chrome WebGL2 GLSL fragment shaders (`src/ink-shader.ts` and
 *      `src/siri-wave-transition.ts`) vs Swift `NotesCore.NoteMotionShaderReference`
 * Asserts max channel diff <= 2/255 across all 4 channels (RGBA).
 *
 * Usage:
 *   node scripts/motion-picture-parity.mjs [--webgl2] [--repo <dir>] [--out <dir>] [--styles ink,siri-wave,blueprint]
 */

import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import * as S from "../src/motion-spec.ts"
import * as R from "../src/motion-reference.ts"
import { diffImages, encodePng } from "./motion-png.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const PERCENTS = [0, 4, 8, 16, 25, 33, 42, 50, 62, 75, 88, 100]
const THEMES = ["light", "dark"]
const SCALES = [2, 3]
const LIMIT = S.MOTION_END_DIFF_LIMIT // 2/255
const SEED = 1234

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]

// Deterministic synthetic anti-aliased "text" bitmap in premultiplied RGBA (zero font variance).
function makeSyntheticGlyphs(logicalW, logicalH, scale, theme, formatted) {
  const width = logicalW * scale
  const height = logicalH * scale
  const data = new Uint8Array(width * height * 4)
  const ink = theme === "dark" ? [250, 250, 250] : [12, 16, 20]

  const blend = (ix, iy, alpha) => {
    if (ix < 0 || iy < 0 || ix >= width || iy >= height || alpha <= 0) return
    const idx = (iy * width + ix) * 4
    const prev = data[idx + 3] / 255
    const next = Math.min(1, Math.max(prev, alpha))
    data[idx] = Math.round(ink[0] * next)
    data[idx + 1] = Math.round(ink[1] * next)
    data[idx + 2] = Math.round(ink[2] * next)
    data[idx + 3] = Math.round(next * 255)
  }

  const drawStroke = (x0, y0, x1, y1, radius) => {
    const pad = radius + 1
    const ix0 = Math.max(0, Math.floor((Math.min(x0, x1) - pad) * scale))
    const iy0 = Math.max(0, Math.floor((Math.min(y0, y1) - pad) * scale))
    const ix1 = Math.min(width - 1, Math.ceil((Math.max(x0, x1) + pad) * scale))
    const iy1 = Math.min(height - 1, Math.ceil((Math.max(y0, y1) + pad) * scale))
    const dx = x1 - x0, dy = y1 - y0
    const len2 = dx * dx + dy * dy
    for (let iy = iy0; iy <= iy1; iy++) {
      const py = (iy + 0.5) / scale
      for (let ix = ix0; ix <= ix1; ix++) {
        const px = (ix + 0.5) / scale
        const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / len2)) : 0
        const dist = Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t))
        const a = 1 - R.smoothstep(radius - 0.55, radius + 0.55, dist)
        if (a > 0.002) blend(ix, iy, a)
      }
    }
  }

  const drawFakeWord = (x, y, glyphs, h, weight) => {
    for (let g = 0; g < glyphs; g++) {
      const gx = x + g * (h * 0.62)
      const gw = h * 0.44
      const kind = (g * 7 + Math.round(x)) % 4
      if (kind === 0) {
        drawStroke(gx, y, gx, y + h, weight)
        drawStroke(gx + gw, y, gx + gw, y + h, weight)
        drawStroke(gx, y + h * 0.5, gx + gw, y + h * 0.5, weight)
      } else if (kind === 1) {
        drawStroke(gx, y, gx + gw, y, weight)
        drawStroke(gx, y + h, gx + gw, y + h, weight)
        drawStroke(gx, y, gx, y + h, weight)
        drawStroke(gx + gw, y, gx + gw, y + h, weight)
      } else if (kind === 2) {
        drawStroke(gx, y + h, gx + gw * 0.5, y, weight)
        drawStroke(gx + gw * 0.5, y, gx + gw, y + h, weight)
      } else {
        drawStroke(gx, y, gx + gw, y + h, weight)
        drawStroke(gx + gw, y, gx, y + h, weight)
      }
    }
  }

  drawFakeWord(8, formatted ? 8 : 10, 9, formatted ? 14 : 10, formatted ? 1.15 : 0.72)
  drawFakeWord(8, 30, 12, 9.5, 0.72)
  if (formatted) drawStroke(12, 53, 12.01, 53, 2.0)
  drawFakeWord(formatted ? 20 : 8, 48, 10, 9.5, 0.72)

  return { width, height, data }
}

function extractSiriWaveShaders(repo) {
  const src = readFileSync(resolve(repo, "src/siri-wave-transition.ts"), "utf8")
  const vm = src.match(/const VERT_SRC = `([\s\S]*?)`/)
  const fm = src.match(/const FRAG_SRC = `([\s\S]*?)`/)
  if (!vm || !fm) throw new Error("Could not extract VERT_SRC / FRAG_SRC from src/siri-wave-transition.ts")
  return { vert: vm[1], frag: fm[1] }
}

async function extractInkShaders(repo) {
  const p = resolve(repo, "src/ink-shader.ts")
  if (!existsSync(p)) return null
  const mod = await import(new URL(`file://${p}`).href)
  if (!mod.inkVertex || !mod.inkFragment) return null
  return { vert: String(mod.inkVertex), frag: String(mod.inkFragment), isV3Atlas: String(mod.inkVertex).includes("uniform vec2 atlas") }
}

function makeWebglRunnerHtml({ swShaders, inkShaders }) {
  return `<!doctype html><meta charset="utf-8"><script>
const SW_VERT = ${JSON.stringify(swShaders.vert)};
const SW_FRAG = ${JSON.stringify(swShaders.frag)};
const INK_VERT = ${JSON.stringify(inkShaders?.vert ?? null)};
const INK_FRAG = ${JSON.stringify(inkShaders?.frag ?? null)};
const INK_V3 = ${JSON.stringify(Boolean(inkShaders?.isV3Atlas))};

function compile(gl, vsSrc, fsSrc) {
  const vs = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(vs, vsSrc); gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) throw new Error("VS: " + gl.getShaderInfoLog(vs));
  const fs = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(fs, fsSrc); gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) throw new Error("FS: " + gl.getShaderInfoLog(fs));
  const p = gl.createProgram(); gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("LINK: " + gl.getProgramInfoLog(p));
  return p;
}

function uploadTex(gl, bytes, w, h) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  return t;
}

const texCache = new Map();
async function getTex(gl, file, w, h) {
  if (texCache.has(file)) return texCache.get(file);
  const res = await fetch("/in/" + encodeURIComponent(file));
  const bytes = new Uint8Array(await res.arrayBuffer());
  const tex = uploadTex(gl, bytes, w, h);
  texCache.set(file, tex);
  return tex;
}

const canvas = document.createElement("canvas");
const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
if (!gl) throw new Error("WebGL2 unavailable");
const dbg = gl.getExtension("WEBGL_debug_renderer_info");
window.glRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
const swProg = compile(gl, SW_VERT, SW_FRAG);
const inkProg = INK_VERT && INK_FRAG ? compile(gl, INK_VERT, INK_FRAG) : null;
const vao = gl.createVertexArray();

window.runBatch = async (jobs) => {
  const ran = [];
  for (const job of jobs) {
    if (job.style === "blueprint") continue;
    if (job.style === "ink" && !inkProg) continue;
    canvas.width = job.width;
    canvas.height = job.height;
    gl.viewport(0, 0, job.width, job.height);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const tBefore = await getTex(gl, job.beforeFile, job.width, job.height);
    const tAfter = await getTex(gl, job.afterFile, job.width, job.height);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tBefore);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tAfter);
    const sizeX = job.width / job.scale, sizeY = job.height / job.scale;

    if (job.style === "siri-wave") {
      gl.useProgram(swProg);
      const u = n => gl.getUniformLocation(swProg, n);
      gl.uniform1i(u("uSrc"), 0);
      gl.uniform1i(u("uDst"), 1);
      gl.uniform2f(u("uSize"), sizeX, sizeY);
      gl.uniform1f(u("uDpr"), job.scale);
      gl.uniform1f(u("uCullLod"), 0);
      gl.uniform2f(u("uOrigin"), job.originX, job.originY);
      for (const [k, v] of Object.entries(job.swUniforms)) {
        const loc = u(k);
        if (!loc) continue;
        if (Array.isArray(v)) gl.uniform3fv(loc, new Float32Array(v));
        else if (k === "uRichCount") gl.uniform1i(loc, v);
        else gl.uniform1f(loc, v);
      }
      gl.bindVertexArray(vao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else if (job.style === "ink") {
      gl.useProgram(inkProg);
      const u = n => gl.getUniformLocation(inkProg, n);
      gl.uniform1i(u("before"), 0);
      gl.uniform1i(u("after"), 1);
      gl.uniform4f(u("frame"), 0, 0, sizeX, sizeY);
      if (INK_V3) {
        gl.uniform2f(u("atlas"), sizeY, job.scale);
        gl.uniform1f(u("glide"), 1.0);
      }
      gl.uniform2f(u("offset"), job.seed & 65535, job.seed >>> 16);
      gl.uniform3f(u("ink"), job.inkRGB[0], job.inkRGB[1], job.inkRGB[2]);
      gl.uniform3f(u("material"), job.inkMat[0], job.inkMat[1], job.inkMat[2]);
      gl.uniform1f(u("time"), job.timeMs);
      gl.uniform1f(u("gain"), job.gain);
      gl.uniform1f(u("darkness"), job.theme === "dark" ? 1.0 : 0.0);
      gl.bindVertexArray(vao);
      for (const line of job.inkLines) {
        gl.disableVertexAttribArray(0);
        gl.disableVertexAttribArray(1);
        gl.disableVertexAttribArray(2);
        gl.disableVertexAttribArray(3);
        if (INK_V3) {
          const cy = line.bandY + line.bandH * 0.5;
          gl.vertexAttrib4f(0, cy, cy, cy, line.bandH * 0.5);
          gl.vertexAttrib4f(1, line.destX, line.destY, line.destW, line.destH);
          gl.vertexAttrib4f(2, line.startMs, line.spanMs, line.amount, line.leadMs);
          gl.vertexAttrib4f(3, line.bulletX, line.bulletY - cy, line.hasBullet ? 1 : 0, line.holdMs);
        } else {
          gl.vertexAttrib4f(0, line.bandX, line.bandY, line.bandW, line.bandH);
          gl.vertexAttrib4f(1, line.destX, line.destY, line.destW, line.destH);
          gl.vertexAttrib4f(2, line.startMs, line.spanMs, line.amount, line.leadMs);
          gl.vertexAttrib4f(3, line.bulletX, line.bulletY, line.hasBullet ? 1 : 0, line.holdMs);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }

    const raw = new Uint8Array(job.width * job.height * 4);
    gl.readPixels(0, 0, job.width, job.height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    // Flip Y from bottom-up WebGL2 framebuffer to top-down row-major RGBA.
    const flipped = new Uint8Array(raw.length);
    const stride = job.width * 4;
    for (let y = 0; y < job.height; y++) {
      flipped.set(raw.subarray((job.height - 1 - y) * stride, (job.height - y) * stride), y * stride);
    }
    const res = await fetch("/out/" + encodeURIComponent(job.glOutFile), {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: flipped,
    });
    if (!res.ok) throw new Error("POST failed for " + job.glOutFile);
    ran.push(job.id);
  }
  return { renderer: window.glRenderer, ranCount: ran.length, hasInk: Boolean(inkProg), inkV3: INK_V3 };
};
window.glReady = true;
</script>`
}

async function runWebglBatch(repo, workDir, jobs) {
  const chromePath = CHROME_CANDIDATES.find(p => p && existsSync(p))
  if (!chromePath) throw new Error("Chrome/Chromium not found for --webgl2")
  const swShaders = extractSiriWaveShaders(repo)
  const inkShaders = await extractInkShaders(repo)
  const html = makeWebglRunnerHtml({ swShaders, inkShaders })

  const server = http.createServer((req, res) => {
    const url = (req.url || "/").split("?")[0]
    if (url.startsWith("/in/")) {
      const f = decodeURIComponent(url.slice(4))
      res.writeHead(200, { "content-type": "application/octet-stream" }).end(readFileSync(join(workDir, f)))
      return
    }
    if (url.startsWith("/out/") && req.method === "POST") {
      const f = decodeURIComponent(url.slice(5))
      const chunks = []
      req.on("data", c => chunks.push(c))
      req.on("end", () => {
        writeFileSync(join(workDir, f), Buffer.concat(chunks))
        res.writeHead(200).end("ok")
      })
      return
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html)
  })
  await new Promise((done, reject) => server.once("error", reject).listen(0, "127.0.0.1", done))
  const port = server.address().port
  const profile = mkdtempSync(join(tmpdir(), "motion-gl-parity-"))
  const chrome = spawn(chromePath, [
    "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--no-first-run",
    "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
    "--enable-webgl", "--ignore-gpu-blocklist", "--force-color-profile=srgb",
    `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] })
  const exited = new Promise(done => { chrome.once("exit", done); chrome.once("error", done) })
  const kill = () => { try { chrome.kill("SIGKILL") } catch {} }
  process.once("exit", kill)
  let socket = null
  const close = async () => {
    process.off("exit", kill)
    try { socket?.close() } catch {}
    server.closeAllConnections(); server.close()
    kill(); await exited
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
  try {
    const wsBrowser = await new Promise((resolveUrl, reject) => {
      let log = ""
      chrome.stderr.on("data", c => {
        log += c
        const m = log.match(/DevTools listening on (ws:\/\/\S+)/)
        if (m) resolveUrl(m[1])
      })
      chrome.once("error", reject)
      chrome.once("exit", code => reject(new Error(`Chrome exited ${code}: ${log.slice(-400)}`)))
    })
    const targets = await (await fetch(`http://${new URL(wsBrowser).host}/json/list`)).json()
    socket = new WebSocket(targets.find(t => t.type === "page").webSocketDebuggerUrl)
    await new Promise((r, j) => { socket.onopen = r; socket.onerror = j })
    let lastId = 0
    const waiting = new Map()
    socket.onmessage = ({ data }) => {
      const m = JSON.parse(data)
      if (!m.id) return
      const w = waiting.get(m.id); waiting.delete(m.id)
      if (m.error) w?.reject(new Error(m.error.message)); else w?.resolve(m.result)
    }
    const send = (method, params = {}) => new Promise((r, j) => {
      const id = ++lastId
      waiting.set(id, { resolve: r, reject: j })
      socket.send(JSON.stringify({ id, method, params }))
    })
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/` })
    for (const end = Date.now() + 30_000; ;) {
      const { result } = await send("Runtime.evaluate", { expression: "Boolean(window.glReady)", returnByValue: true }).catch(() => ({ result: { value: false } }))
      if (result?.value) break
      if (Date.now() > end) throw new Error("WebGL2 parity page did not become ready")
      await new Promise(r => setTimeout(r, 50))
    }
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression: `window.runBatch(${JSON.stringify(jobs)})`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  } finally {
    await close()
  }
}

function compareRgba(a, b) {
  let maxDiff = 0, changedPx = 0
  for (let i = 0; i < a.length; i += 4) {
    let pm = 0
    for (let c = 0; c < 4; c++) {
      const d = Math.abs(a[i + c] - b[i + c])
      if (d > pm) pm = d
    }
    if (pm > 0) {
      changedPx++
      if (pm > maxDiff) maxDiff = pm
    }
  }
  return { maxDiff, changedPx }
}

function buildSiriWaveUniforms(job) {
  const tt = R.clamp01(job.t)
  const stops = (job.theme === "dark"
    ? [S.SIRI_WAVE_SPECTRUM_DARK_0, S.SIRI_WAVE_SPECTRUM_DARK_1, S.SIRI_WAVE_SPECTRUM_DARK_2, S.SIRI_WAVE_SPECTRUM_DARK_3, S.SIRI_WAVE_SPECTRUM_DARK_4, S.SIRI_WAVE_SPECTRUM_DARK_5]
    : [S.SIRI_WAVE_SPECTRUM_LIGHT_0, S.SIRI_WAVE_SPECTRUM_LIGHT_1, S.SIRI_WAVE_SPECTRUM_LIGHT_2, S.SIRI_WAVE_SPECTRUM_LIGHT_3, S.SIRI_WAVE_SPECTRUM_LIGHT_4, S.SIRI_WAVE_SPECTRUM_LIGHT_5]
  ).flatMap(h => [...R.srgbToOklab(R.hexToRgb01(h))])
  return {
    uAspect: S.SIRI_WAVE_ASPECT,
    uEMin: job.eMin,
    uERange: job.eRange,
    uFront: R.siriWaveFront(tt, job.speed),
    uCw: job.crestWidth,
    uGate: R.smoothstep(S.SIRI_WAVE_GATE_OPEN, S.SIRI_WAVE_GATE_FULL, tt) * (1 - R.smoothstep(S.SIRI_WAVE_GATE_FADE, S.SIRI_WAVE_GATE_CLOSED, tt)),
    uAmp: S.SIRI_WAVE_REFRACT_PX * Math.min(job.gain, 1.25),
    uAberr: S.SIRI_WAVE_ABERRATION,
    uBlur: S.SIRI_WAVE_BLUR_PX,
    uSettle: S.SIRI_WAVE_PUSH_PX,
    uEmergeLead: S.SIRI_WAVE_GLIDE_MIN,
    uSettleTrail: S.SIRI_WAVE_GLIDE_MAX,
    uDone: R.smoothstep(S.SIRI_WAVE_DONE_START, S.SIRI_WAVE_HANDOFF_START, tt),
    uGlowBand: S.SIRI_WAVE_GLOW_FROM + (S.SIRI_WAVE_GLOW_TO - S.SIRI_WAVE_GLOW_FROM) * R.easeInOutSine(tt / S.SIRI_WAVE_GLOW_SPAN),
    uGlowGate: R.smoothstep(0, 0.03, tt),
    uGlowWidth: S.SIRI_WAVE_GLOW_WIDTH,
    uGlowRest: S.SIRI_WAVE_GLOW_REST,
    uGlowPeak: S.SIRI_WAVE_GLOW_PEAK,
    uCool: 1 - R.smoothstep(S.SIRI_WAVE_COOL_START, S.SIRI_WAVE_COOL_END, tt),
    uSrcTint: job.theme === "dark" ? S.SIRI_WAVE_TINT_SRC_DARK : S.SIRI_WAVE_TINT_SRC_LIGHT,
    uDstTint: job.theme === "dark" ? S.SIRI_WAVE_TINT_DST_DARK : S.SIRI_WAVE_TINT_DST_LIGHT,
    uWakeRest: S.SIRI_WAVE_WAKE_LEAD,
    uWakeLen: S.SIRI_WAVE_WAKE_LENGTH,
    uDark: job.theme === "dark" ? 1 : 0,
    uField: S.SIRI_WAVE_FIELD_PX,
    uDrift: tt * S.SIRI_WAVE_DRIFT_SCALE,
    uSheen: job.theme === "dark" ? S.SIRI_WAVE_SHEEN_DARK : S.SIRI_WAVE_SHEEN_LIGHT,
    uSpec: stops,
    uRichCount: 0,
  }
}

function parseArgs(argv) {
  const opts = { out: null, repo: ROOT, webgl2: false, styles: ["ink", "siri-wave", "blueprint"] }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") opts.out = resolve(argv[++i])
    else if (argv[i] === "--repo") opts.repo = resolve(argv[++i])
    else if (argv[i] === "--webgl2") opts.webgl2 = true
    else if (argv[i] === "--styles") opts.styles = argv[++i].split(",").map(s => s.trim()).filter(Boolean)
  }
  return opts
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.out) mkdirSync(opts.out, { recursive: true })
  const workDir = mkdtempSync(join(tmpdir(), "motion-pic-parity-"))
  const logicalW = 128
  const logicalH = 68

  try {
    // Center each band around destY + destH / 2 (matching V3 inkVertex: dest.y = center - dest.h / 2).
    const inkLines = [
      { ...R.inkLineTiming(0.0, 80, true, false), bandX: 0, bandY: 4, bandW: logicalW, bandH: 22, destX: 8, destY: 8, destW: 80, destH: 14, amount: 1.0, bulletX: 0, bulletY: 0, hasBullet: false, holdMs: S.INK_HOLD_CHANGED_MS },
      { ...R.inkLineTiming(0.45, 76, false, false), bandX: 0, bandY: 26, bandW: logicalW, bandH: 18, destX: 8, destY: 30, destW: 76, destH: 10, amount: S.INK_PARAGRAPH, bulletX: 0, bulletY: 0, hasBullet: false, holdMs: S.INK_HOLD_SAME_MS },
      { ...R.inkLineTiming(0.9, 64, false, false), bandX: 0, bandY: 44, bandW: logicalW, bandH: 18, destX: 20, destY: 48, destW: 64, destH: 10, amount: S.INK_LIST, bulletX: 12, bulletY: 53, hasBullet: true, holdMs: S.INK_HOLD_CHANGED_MS },
    ]
    const bpLines = [
      { x: 8, y: 8, w: 80, h: 14, normY: 0.15, isPromotedHeading: true },
      { x: 8, y: 30, w: 76, h: 10, normY: 0.5, isPromotedHeading: false },
      { x: 20, y: 46, w: 64, h: 10, normY: 0.85, isPromotedHeading: false },
    ]

    const inputs = new Map()
    const jobs = []
    for (const scale of SCALES) {
      for (const theme of THEMES) {
        const before = makeSyntheticGlyphs(logicalW, logicalH, scale, theme, false)
        const after = makeSyntheticGlyphs(logicalW, logicalH, scale, theme, true)
        const bFile = `before-${theme}-${scale}x.rgba`
        const aFile = `after-${theme}-${scale}x.rgba`
        writeFileSync(join(workDir, bFile), before.data)
        writeFileSync(join(workDir, aFile), after.data)
        inputs.set(`${theme}-${scale}`, { before, after })
        const inkRGB = theme === "dark" ? [250 / 255, 250 / 255, 250 / 255] : [12 / 255, 16 / 255, 20 / 255]

        for (const style of opts.styles) {
          for (const pct of PERCENTS) {
            const id = `${style}-${theme}-${scale}x-p${String(pct).padStart(3, "0")}`
            const outFile = `swift-${id}.rgba`
            const glOutFile = `gl-${id}.rgba`
            const t = pct / 100
            if (style === "ink") {
              jobs.push({ id, style, width: before.width, height: before.height, scale, theme, beforeFile: bFile, afterFile: aFile, outFile, glOutFile, timeMs: t * S.INK_DURATION_MS, seed: SEED, inkRGB, inkMat: [S.INK_HEADING_REACH, S.INK_BODY_REACH, S.INK_BEND], gain: 1.0, inkLines })
            } else if (style === "siri-wave") {
              const j = { id, style, width: before.width, height: before.height, scale, theme, beforeFile: bFile, afterFile: aFile, outFile, glOutFile, t, originX: logicalW * 0.5, originY: -10, eMin: 12, eRange: 64, crestWidth: S.SIRI_WAVE_CREST_WIDTH, gain: 1.0, speed: 1.0 }
              j.swUniforms = buildSiriWaveUniforms(j)
              jobs.push(j)
            } else if (style === "blueprint") {
              jobs.push({ id, style, width: before.width, height: before.height, scale, theme, beforeFile: bFile, afterFile: aFile, outFile, glOutFile, t, bpLines })
            }
          }
        }
      }
    }

    writeFileSync(join(workDir, "manifest.json"), JSON.stringify({ jobs }))

    const env = { ...process.env, MOTION_PICTURE_DIR: workDir }
    if (!env.PATH?.includes(".local/share/swiftly/bin")) {
      const swiftBin = resolve(process.env.HOME || "", ".local/share/swiftly/bin")
      if (existsSync(swiftBin)) env.PATH = `${swiftBin}:${env.PATH}`
    }
    execFileSync("swift", ["test", "--filter", "testPictureParityIfConfigured"], { cwd: ROOT, env, stdio: "inherit" })

    let glInfo = null
    if (opts.webgl2) {
      glInfo = await runWebglBatch(opts.repo, workDir, jobs)
      console.error(`[motion-picture-parity] WebGL2 rendered ${glInfo.ranCount} frames on ${glInfo.renderer} (hasInk=${glInfo.hasInk}, v3=${glInfo.inkV3})`)
    }

    const cpuSummary = {}
    const glSummary = {}
    let failures = 0
    for (const job of jobs) {
      const { before, after } = inputs.get(`${job.theme}-${job.scale}`)
      const swiftBytes = new Uint8Array(readFileSync(join(workDir, job.outFile)))
      let tsImg
      if (job.style === "ink") {
        tsImg = R.renderInkReference(before, after, {
          frameX: 0, frameY: 0, scale: job.scale, timeMs: job.timeMs, seed: job.seed,
          theme: job.theme, inkRgb: job.inkRGB, gain: job.gain, lines: job.inkLines,
        })
      } else if (job.style === "siri-wave") {
        tsImg = R.renderSiriWaveReference(before, after, {
          scale: job.scale, t: job.t, theme: job.theme, originX: job.originX, originY: job.originY,
          eMin: job.eMin, eRange: job.eRange, crestWidth: job.crestWidth, gain: job.gain, speed: job.speed,
        })
      } else {
        tsImg = R.renderBlueprintReference(before, after, {
          scale: job.scale, t: job.t, theme: job.theme, lines: job.bpLines,
        })
      }
      const key = `${job.style}-${job.theme}-${job.scale}x`
      const c = compareRgba(tsImg.data, swiftBytes)
      const cb = cpuSummary[key] ?? { frames: 0, maxChannelDiff: 0, totalChangedPx: 0 }
      cb.frames++; cb.totalChangedPx += c.changedPx
      if (c.maxDiff > cb.maxChannelDiff) cb.maxChannelDiff = c.maxDiff
      cpuSummary[key] = cb
      if (c.maxDiff > LIMIT) {
        failures++
        console.error(`[FAIL CPU] ${job.id}: maxDiff=${c.maxDiff}/255 changedPx=${c.changedPx}`)
      }

      if (opts.webgl2 && existsSync(join(workDir, job.glOutFile))) {
        const glBytes = new Uint8Array(readFileSync(join(workDir, job.glOutFile)))
        const g = compareRgba(glBytes, swiftBytes)
        const gb = glSummary[key] ?? { frames: 0, maxChannelDiff: 0, totalChangedPx: 0, worstId: job.id }
        gb.frames++; gb.totalChangedPx += g.changedPx
        if (g.maxDiff > gb.maxChannelDiff) { gb.maxChannelDiff = g.maxDiff; gb.worstId = job.id }
        glSummary[key] = gb
        if (g.maxDiff > LIMIT) {
          failures++
          console.error(`[FAIL WebGL2] ${job.id}: maxDiff=${g.maxDiff}/255 changedPx=${g.changedPx}`)
          if (opts.out) {
            const d = diffImages({ width: job.width, height: job.height, data: glBytes }, { width: job.width, height: job.height, data: swiftBytes }, { amplify: 20, makeHeatmap: true })
            writeFileSync(join(opts.out, `gl-${job.id}-diff.png`), encodePng(d.heatmap))
          }
        }
      }
    }

    console.log(`\n=== Motion Picture Parity: TS CPU vs Swift CPU (${jobs.length} frames, limit <= ${LIMIT}/255) ===`)
    for (const [k, b] of Object.entries(cpuSummary)) {
      console.log(`  ${k.padEnd(22)} frames=${b.frames} maxDiff=${b.maxChannelDiff}/255 changedPx=${b.totalChangedPx} (${b.maxChannelDiff <= LIMIT ? "PASS" : "FAIL"})`)
    }
    if (opts.webgl2) {
      console.log(`\n=== Motion Picture Parity: WebGL2 GLSL vs Swift CPU (limit <= ${LIMIT}/255) ===`)
      for (const [k, b] of Object.entries(glSummary)) {
        console.log(`  ${k.padEnd(22)} frames=${b.frames} maxDiff=${b.maxChannelDiff}/255 changedPx=${b.totalChangedPx} worst=${b.worstId} (${b.maxChannelDiff <= LIMIT ? "PASS" : "FAIL"})`)
      }
    }
    if (opts.out) {
      writeFileSync(join(opts.out, "picture-parity-report.json"), JSON.stringify({
        generatedAt: new Date().toISOString(),
        repo: opts.repo,
        totalFrames: jobs.length,
        limit: LIMIT,
        webgl2: glInfo,
        failures,
        cpuSummary,
        glSummary: opts.webgl2 ? glSummary : null,
      }, null, 2))
    }
    if (failures > 0) process.exit(1)
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

main().catch(err => {
  console.error("[motion-picture-parity] FATAL:", err?.stack || err)
  process.exit(1)
})
