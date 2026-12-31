#!/usr/bin/env node
/**
 * Automated Motion Lab repeat-test runner and side-by-side strip recorder.
 *
 * Serves `.demo/` (run `npm run build:demo` first), opens `/motion-lab.html` in headless Chrome
 * with WebGL2 SwiftShader, and runs:
 *   1. Side-by-side 4-up capture (1× real-speed bursts + a `< 2,000 px` wide composite strip)
 *   2. 20 times in a row (same note, 2 s apart, varying seeds) — logs per-run & per-style frame
 *      timings and checks for residual overlay layers / JS errors after every run.
 *   3. 10 different notes (1 s reading pause between notes) — logs per-note metrics and checks
 *      for residual overlay layers / JS errors.
 *
 * Usage:
 *   node scripts/motion-repeat.mjs --out /tmp/repeat [--theme light|dark] [--width 1600] [--height 820] [--gap-ms 2000] [--skip-repeat] [--skip-ten]
 */

import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".woff2": "font/woff2",
}

function parseArgs(argv) {
  const opts = {
    out: resolve(tmpdir(), "motion-repeat"),
    demoDir: resolve(ROOT, ".demo"),
    theme: "light",
    width: 1600,
    height: 780,
    skipRepeat: false,
    skipTen: false,
    mp4: true,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--out") opts.out = resolve(argv[++i])
    else if (a === "--demo-dir") opts.demoDir = resolve(argv[++i])
    else if (a === "--theme") opts.theme = argv[++i]
    else if (a === "--width") opts.width = Number(argv[++i])
    else if (a === "--height") opts.height = Number(argv[++i])
    else if (a === "--skip-repeat") opts.skipRepeat = true
    else if (a === "--skip-ten") opts.skipTen = true
    else if (a === "--no-mp4") opts.mp4 = false
  }
  return opts
}

function startStaticServer(demoDir) {
  return new Promise(resolveServer => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0]
      if (urlPath === "/favicon.ico") { res.writeHead(204).end(); return }
      const rel = urlPath === "/" ? "motion-lab.html" : urlPath.replace(/^\/+/, "")
      const file = resolve(demoDir, rel)
      if (!file.startsWith(demoDir) || !existsSync(file)) {
        res.writeHead(404).end("not found")
        return
      }
      res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" })
      res.end(readFileSync(file))
    })
    server.listen(0, "127.0.0.1", () => resolveServer(server))
  })
}

async function launchChrome(chromePath, width, height) {
  const profile = mkdtempSync(join(tmpdir(), "motion-repeat-"))
  const chrome = spawn(chromePath, [
    "--headless=new",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    `--window-size=${width},${height}`,
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] })
  const exited = new Promise(done => { chrome.once("exit", done); chrome.once("error", done) })
  const ws = await new Promise((res, rej) => {
    let s = ""
    chrome.stderr.on("data", c => {
      s += c
      const m = s.match(/DevTools listening on (ws:\/\/\S+)/)
      if (m) res(m[1])
    })
    chrome.once("error", rej)
  })
  const targets = await (await fetch(`http://${new URL(ws).host}/json/list`)).json()
  const sock = new WebSocket(targets.find(t => t.type === "page").webSocketDebuggerUrl)
  await new Promise(r => { sock.onopen = r })
  let id = 0
  const wait = new Map()
  const listeners = new Map()
  sock.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.id) {
      const w = wait.get(m.id); wait.delete(m.id)
      if (m.error) w.rej(new Error(m.error.message || JSON.stringify(m.error)))
      else w.res(m.result)
    } else if (m.method && listeners.has(m.method)) {
      for (const fn of listeners.get(m.method)) fn(m.params)
    }
  }
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id
    wait.set(i, { res, rej })
    sock.send(JSON.stringify({ id: i, method, params }))
  })
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, [])
    listeners.get(method).push(fn)
  }
  const close = async () => {
    try { sock.close() } catch {}
    chrome.kill("SIGKILL")
    await exited
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5 }) } catch {}
  }
  return { send, on, close }
}

const READ_STATE_JS = `(() => {
  const status = document.querySelector(".ml-status")?.textContent?.trim() ?? "";
  const seed = Number(document.querySelector(".ml-seed")?.value ?? NaN);
  const domNodes = document.querySelectorAll("*").length;
  const cards = [...document.querySelectorAll(".ml-card")].map(c => {
    const name = c.querySelector(".ml-card-name")?.textContent?.trim() ?? "";
    const metrics = [...c.querySelectorAll(".ml-card-metrics span")].map(s => s.textContent?.trim() ?? "");
    const pane = c.querySelector(".ml-pane");
    const extraChildren = pane ? [...pane.children].filter(el => !el.classList.contains("ml-pane-raw") && !el.classList.contains("ml-pane-fmt")).length : -1;
    const rawOp = pane?.querySelector(".ml-pane-raw")?.style.opacity ?? "";
    const fmtOp = pane?.querySelector(".ml-pane-fmt")?.style.opacity ?? "";
    return { name, metrics, extraChildren, rawOp, fmtOp };
  });
  return { status, seed, domNodes, cards };
})()`

function clickButtonJs(text) {
  return `(() => {
    const btn = [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === ${JSON.stringify(text)});
    if (!btn) return false;
    btn.click();
    return true;
  })()`
}

function parseMetrics(spans) {
  if (!spans || spans.length < 6) return null
  const num = (s, re = /([\d.]+)\s*(?:ms|frames)?$/i) => Number((s.match(re) || ["", "NaN"])[1])
  return {
    renderer: spans[0],
    frames: num(spans[1], /^(\d+)\s+frames/i),
    p50: num(spans[2], /^p50\s+([\d.]+)/i),
    p95: num(spans[3], /^p95\s+([\d.]+)/i),
    max: num(spans[4], /^max\s+([\d.]+)/i),
    wallMs: num(spans[5], /^wall\s+([\d.]+)/i),
  }
}

async function composeGrid(send, tiles, title, outPath, maxWidth = 1920, cols = 2) {
  const payload = tiles.map(t => ({ label: t.label, b64: t.buf.toString("base64") }))
  const { result, exceptionDetails } = await send("Runtime.evaluate", {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      const tiles = ${JSON.stringify(payload)};
      const pad = 10, headH = 38, lblH = 22, cols = ${cols};
      const tileW = Math.floor((${maxWidth} - pad * (cols + 1)) / cols);
      const imgs = [];
      for (const t of tiles) {
        const res = await fetch("data:image/png;base64," + t.b64);
        imgs.push({ label: t.label, bmp: await createImageBitmap(await res.blob()) });
      }
      const rows = Math.ceil(imgs.length / cols);
      const aspect = imgs[0].bmp.height / imgs[0].bmp.width;
      const tileH = Math.round(tileW * aspect);
      const W = pad + cols * (tileW + pad);
      const H = headH + pad + rows * (lblH + tileH + pad);
      const c = document.createElement("canvas");
      c.width = W; c.height = H;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#11151c"; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#f3f4f6"; ctx.font = "600 15px ui-sans-serif, system-ui, sans-serif";
      ctx.fillText(${JSON.stringify(title)}, pad, 24);
      imgs.forEach(({ label, bmp }, i) => {
        const col = i % cols, row = Math.floor(i / cols);
        const x = pad + col * (tileW + pad), y = headH + pad + row * (lblH + tileH + pad);
        ctx.fillStyle = "#1b222e"; ctx.fillRect(x, y, tileW, lblH);
        ctx.fillStyle = "#e5e7eb"; ctx.font = "600 12px ui-monospace, monospace";
        ctx.fillText(label, x + 8, y + 15);
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
        ctx.drawImage(bmp, x, y + lblH, tileW, tileH);
        ctx.strokeStyle = "#2d3542"; ctx.strokeRect(x + 0.5, y + 0.5, tileW - 1, lblH + tileH - 1);
        bmp.close();
      });
      return { width: W, height: H, dataUrl: c.toDataURL("image/png") };
    })()`,
  })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  const b64 = result.value.dataUrl.replace(/^data:image\/png;base64,/, "")
  writeFileSync(outPath, Buffer.from(b64, "base64"))
  return { width: result.value.width, height: result.value.height }
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!existsSync(join(opts.demoDir, "motion-lab.html"))) {
    throw new Error(`Missing ${join(opts.demoDir, "motion-lab.html")} — run npm run build:demo first`)
  }
  const chromePath = CHROME_CANDIDATES.find(p => p && existsSync(p))
  if (!chromePath) throw new Error("Chrome not found")
  mkdirSync(opts.out, { recursive: true })

  const server = await startStaticServer(opts.demoDir)
  const { send, on, close } = await launchChrome(chromePath, opts.width, opts.height)
  const errors = []
  on("Runtime.exceptionThrown", p => errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || "exception"))
  on("Log.entryAdded", p => { if (p.entry?.level === "error") errors.push(p.entry.text) })

  try {
    await send("Page.enable")
    await send("Runtime.enable")
    await send("Log.enable")
    await send("Performance.enable")
    const readPerf = async () => {
      const { metrics } = await send("Performance.getMetrics")
      const map = Object.fromEntries(metrics.map(m => [m.name, m.value]))
      return { jsHeapUsedBytes: map.JSHeapUsedSize ?? null, cdpNodes: map.Nodes ?? null, listeners: map.JSEventListeners ?? null }
    }
    await send("Emulation.setDeviceMetricsOverride", {
      width: opts.width, height: opts.height, deviceScaleFactor: 1, mobile: false,
    })
    await send("Page.bringToFront")
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/motion-lab.html` })

    const evalJs = async expr => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
      return result?.value
    }

    for (const deadline = Date.now() + 20_000; ;) {
      const n = await evalJs(`document.querySelectorAll(".ml-card").length`).catch(() => 0)
      if (n === 4) break
      if (Date.now() > deadline) throw new Error("Motion Lab failed to render 4 cards")
      await sleep(100)
    }

    if (opts.theme === "dark") {
      await evalJs(clickButtonJs("Light"))
      await sleep(150)
    }

    const shot = async () => {
      const { data } = await send("Page.captureScreenshot", { format: "png" })
      return Buffer.from(data, "base64")
    }

    // 1. Side-by-side 4-up capture at 0.25x so all 4 styles are cleanly sampled mid-flight
    console.log(`[motion-repeat] capturing side-by-side 4-up (${opts.theme})...`)
    await evalJs(clickButtonJs("0.25×"))
    await sleep(100)
    const sbsTiles = []
    const sbsFramesDir = mkdtempSync(join(tmpdir(), "sbs-frames-"))
    // Use Play all with Vary off -> fixed seed 1234
    await evalJs(clickButtonJs("Vary")) // toggle off
    await sleep(80)
    const clickedPlay = await evalJs(clickButtonJs("Play all"))
    if (!clickedPlay) throw new Error("Play all button not found")
    // 0.25x -> 980ms virtual = ~3920ms wall
    const tStart = Date.now()
    let fIdx = 0
    const wantedMs = [0, 120, 240, 360, 500, 660, 820, 980]
    let nextWanted = 0
    while (Date.now() - tStart < 4500) {
      const buf = await shot()
      const virtualMs = Math.round((Date.now() - tStart) * 0.25)
      if (opts.mp4) writeFileSync(join(sbsFramesDir, `f-${String(fIdx++).padStart(4, "0")}.png`), buf)
      if (nextWanted < wantedMs.length && virtualMs >= wantedMs[nextWanted]) {
        sbsTiles.push({ label: `~${virtualMs} ms (virtual, 0.25×)`, buf })
        nextWanted++
      }
      await sleep(30)
    }
    if (sbsTiles.length) {
      const sbsPath = join(opts.out, `side-by-side-4up-${opts.theme}.png`)
      const dim = await composeGrid(send, sbsTiles.slice(0, 8), `Motion Lab 4-up side-by-side (${opts.theme}, seed 1234, mixed note)`, sbsPath, 1920, 2)
      console.log(`[motion-repeat] wrote ${sbsPath} (${dim.width}x${dim.height})`)
    }
    if (opts.mp4 && fIdx > 5) {
      const fpsActual = Math.max(2, Math.round(fIdx / 4.5))
      const mp4025 = join(opts.out, `side-by-side-4up-${opts.theme}-0.25x.mp4`)
      const mp41x = join(opts.out, `side-by-side-4up-${opts.theme}-1x.mp4`)
      spawnSync("ffmpeg", ["-y", "-framerate", String(fpsActual), "-i", join(sbsFramesDir, "f-%04d.png"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", mp4025], { stdio: "ignore" })
      spawnSync("ffmpeg", ["-y", "-framerate", String(fpsActual * 4), "-i", join(sbsFramesDir, "f-%04d.png"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", mp41x], { stdio: "ignore" })
      console.log(`[motion-repeat] wrote ${mp41x} & ${mp4025} (${fIdx} raw frames @ ${fpsActual} fps capture)`)
    }
    rmSync(sbsFramesDir, { recursive: true, force: true })

    // Switch back to 1x + Vary on for real-speed repeat-test sequences
    await evalJs(clickButtonJs("1×"))
    await evalJs(clickButtonJs("Vary"))
    await sleep(150)

    const report = {
      generatedAt: new Date().toISOString(),
      theme: opts.theme,
      viewport: { width: opts.width, height: opts.height },
      repeat20: [],
      tenNotes: [],
      errors,
    }

    // 2. 20 times in a row (2 s apart)
    if (!opts.skipRepeat) {
      console.log("[motion-repeat] running 20 times in a row (2 s apart, 1×)...")
      await evalJs(clickButtonJs("20 times in a row"))
      let seenFinished = 0
      const repeatTiles = []
      const deadline = Date.now() + 180_000
      while (Date.now() < deadline) {
        const st = await evalJs(READ_STATE_JS)
        const mFin = st.status.match(/finished (\d+) \/ 20/)
        const done = st.status.includes("20 / 20 runs finished")
        const finNum = done ? 20 : mFin ? Number(mFin[1]) : 0
        if (finNum > seenFinished) {
          seenFinished = finNum
          const perf = await readPerf()
          const row = {
            run: finNum,
            seed: st.seed,
            domNodes: st.domNodes,
            ...perf,
            status: st.status,
            styles: Object.fromEntries(st.cards.map(c => [c.name, { ...parseMetrics(c.metrics), extraChildren: c.extraChildren }])),
            residualOverlays: st.cards.reduce((a, c) => a + Math.max(0, c.extraChildren), 0),
          }
          report.repeat20.push(row)
          console.log(`  run ${finNum}/20 seed=${st.seed} nodes=${st.domNodes} heapMB=${perf.jsHeapUsedBytes ? (perf.jsHeapUsedBytes / 1048576).toFixed(1) : "?"} residual=${row.residualOverlays} ` + st.cards.map(c => `${c.name}:${parseMetrics(c.metrics)?.p95?.toFixed(1) ?? "?"}ms/${Math.round(parseMetrics(c.metrics)?.wallMs ?? 0)}ms`).join(" "))
          if ([1, 3, 10, 20].includes(finNum)) {
            repeatTiles.push({ label: `Run ${finNum}/20 settled (${st.status.slice(0, 48)})`, buf: await shot() })
          }
        }
        if (done) break
        await sleep(250)
      }
      if (repeatTiles.length) {
        const p = join(opts.out, `repeat20-checkpoints-${opts.theme}.png`)
        await composeGrid(send, repeatTiles, `Motion Lab Repeat Test — 20 runs (2 s apart, ${opts.theme})`, p, 1920, 2)
      }
    }

    // 3. 10 different notes (1 s reading pause)
    if (!opts.skipTen) {
      console.log("[motion-repeat] running 10 different notes (1 s pause, 1×)...")
      await evalJs(clickButtonJs("10 different notes"))
      let seenNote = 0
      const tenTiles = []
      const deadline = Date.now() + 120_000
      while (Date.now() < deadline) {
        const st = await evalJs(READ_STATE_JS)
        const mRead = st.status.match(/reading (\d+) \/ 10 · (.+?) \(1 s\)/)
        const done = st.status.includes("10 / 10 notes finished")
        const nNum = done ? 10 : mRead ? Number(mRead[1]) : 0
        if (nNum > seenNote) {
          seenNote = nNum
          const perf = await readPerf()
          const row = {
            noteIndex: nNum,
            seed: st.seed,
            domNodes: st.domNodes,
            ...perf,
            label: mRead ? mRead[2] : "10. Weekend recipe",
            styles: Object.fromEntries(st.cards.map(c => [c.name, { ...parseMetrics(c.metrics), extraChildren: c.extraChildren }])),
            residualOverlays: st.cards.reduce((a, c) => a + Math.max(0, c.extraChildren), 0),
          }
          report.tenNotes.push(row)
          console.log(`  note ${nNum}/10 (${row.label}) seed=${st.seed} nodes=${st.domNodes} heapMB=${perf.jsHeapUsedBytes ? (perf.jsHeapUsedBytes / 1048576).toFixed(1) : "?"} residual=${row.residualOverlays}`)
          if ([1, 2, 5, 9, 10].includes(nNum)) {
            tenTiles.push({ label: `Note ${nNum}/10: ${row.label}`, buf: await shot() })
          }
        }
        if (done) break
        await sleep(200)
      }
      if (tenTiles.length) {
        const p = join(opts.out, `ten-notes-checkpoints-${opts.theme}.png`)
        await composeGrid(send, tenTiles, `Motion Lab Repeat Test — 10 Different Notes (1 s pause, ${opts.theme})`, p, 1920, 2)
      }
    }

    const r1 = report.repeat20[0], r20 = report.repeat20[report.repeat20.length - 1]
    report.summary = {
      repeatRuns: report.repeat20.length,
      tenNotesRuns: report.tenNotes.length,
      uniqueRepeatSeeds: new Set(report.repeat20.map(r => r.seed)).size,
      maxResidualOverlays: Math.max(0, ...report.repeat20.map(r => r.residualOverlays), ...report.tenNotes.map(r => r.residualOverlays)),
      run1VsRun20: r1 && r20 ? {
        domNodes: [r1.domNodes, r20.domNodes],
        cdpNodes: [r1.cdpNodes, r20.cdpNodes],
        listeners: [r1.listeners, r20.listeners],
        jsHeapUsedMB: [r1.jsHeapUsedBytes && +(r1.jsHeapUsedBytes / 1048576).toFixed(2), r20.jsHeapUsedBytes && +(r20.jsHeapUsedBytes / 1048576).toFixed(2)],
      } : null,
      errorCount: errors.length,
    }
    const rPath = join(opts.out, `repeat-report-${opts.theme}.json`)
    writeFileSync(rPath, JSON.stringify(report, null, 2))
    console.log(`[motion-repeat] wrote ${rPath} (errors=${errors.length}, uniqueSeeds=${report.summary.uniqueRepeatSeeds}, maxResidual=${report.summary.maxResidualOverlays})`)
  } finally {
    server.close()
    await close()
  }
}

main().catch(e => { console.error(e); process.exit(1) })
