#!/usr/bin/env node
/**
 * Composes ONE consolidated visual-review PNG (< 2,000 px wide) with one row per target:
 *   [Before mid (baseline)] | [After mid] | [6 handoff frames (-50, -33.3, -16.7, last, +2, +16.7 ms)]
 * PLUS compact Check 6/7/8 metrics stamped in each row header.
 *
 * Uses headless Chrome's 2D canvas (zero extra npm deps) and slices directly from
 * `*-strip.png` and `*-handoff-6.png` produced by `scripts/motion-record.mjs`.
 *
 * Usage:
 *   node scripts/motion-review-sheet.mjs \
 *     --before scratch/recordings/baseline \
 *     --after scratch/recordings/after-legacy-fixes \
 *     --targets siri-wave-webgl2-dark,blueprint-dom-light,gemini-dom-dark \
 *     --out scratch/recordings/review-sheet.png \
 *     [--max-width 1920] [--title "Existing Styles Review"]
 */

import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]

function parseArgs(argv) {
  const opts = { before: null, after: [], targets: [], out: null, maxWidth: 1920, title: "Auto Format Motion — Before | After | 6-Frame Handoff" }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--before") opts.before = resolve(argv[++i])
    else if (a === "--after") opts.after.push(...argv[++i].split(",").map(s => s.trim()).filter(Boolean).map(s => resolve(s)))
    else if (a === "--targets") opts.targets.push(...argv[++i].split(",").map(s => s.trim()).filter(Boolean))
    else if (a === "--out") opts.out = resolve(argv[++i])
    else if (a === "--max-width") opts.maxWidth = Number(argv[++i])
    else if (a === "--title") opts.title = argv[++i]
  }
  if (!opts.after.length || !opts.out || !opts.targets.length) {
    throw new Error("Required: --after <dir[,dir2,...]> --targets <a,b,...> --out <file.png>")
  }
  return opts
}

function loadReportMap(dirs) {
  const map = new Map()
  const list = Array.isArray(dirs) ? dirs : dirs ? [dirs] : []
  for (const dir of list) {
    for (const name of ["baseline-report.json", "report.json"]) {
      const p = join(dir, name)
      if (existsSync(p)) {
        const r = JSON.parse(readFileSync(p, "utf8"))
        for (const x of r.results || []) map.set(x.label, x)
      }
    }
  }
  return map
}

function findInDirs(dirs, filename) {
  for (const dir of dirs) {
    const p = join(dir, filename)
    if (existsSync(p)) return p
  }
  return null
}

const HTML = `<!doctype html><meta charset="utf-8"><script>
async function load(url) {
  const res = await fetch(url);
  if (!res.ok) return null;
  return await createImageBitmap(await res.blob());
}
// Matches scripts/motion-record.mjs composeStrip layout: header=48, pad=12, labelH=20, cols=4, tileW=360.
function tileRect(img, index, isHandoff) {
  const header = 48, pad = 12, labelH = 20, cols = 4, tileW = 360;
  // In handoff-6.png there are 12 tiles (6 frames + 6 diffs), 3 rows, no zoom -> derive tileH from total height.
  const rows = 3;
  const tileH = isHandoff
    ? Math.round((img.height - header - pad - 4) / rows - labelH - pad)
    : tileW; // fallback; overridden below
  const c = index % cols, r = Math.floor(index / cols);
  return { x: pad + c * (tileW + pad), y: header + pad + r * (tileH + labelH + pad), w: tileW, h: tileH + labelH };
}
window.compose = async ({ title, maxWidth, rows }) => {
  const cols = 8; // before(mid 33%) | after(mid 33%) | 6 handoff frames
  const pad = 10, rowHeadH = 24, headerH = 44;
  const tileW = Math.floor((Math.min(maxWidth, 1980) - pad * (cols + 1)) / cols);
  const loaded = [];
  for (const row of rows) {
    const bStrip = row.beforeStrip ? await load("/f/" + encodeURIComponent(row.beforeStrip)) : null;
    const aStrip = row.afterStrip ? await load("/f/" + encodeURIComponent(row.afterStrip)) : null;
    const hStrip = row.afterHandoff ? await load("/f/" + encodeURIComponent(row.afterHandoff)) : null;
    // Derive exact source tileH from hStrip (no zoom block).
    const srcTileH = hStrip ? Math.round((hStrip.height - 48 - 12 - 4) / 3 - 20 - 12) : 260;
    const dstTileH = Math.round(tileW * ((srcTileH + 20) / 360));
    loaded.push({ row, bStrip, aStrip, hStrip, srcTileH, dstTileH });
  }
  const totalW = pad + cols * (tileW + pad);
  const totalH = headerH + pad + loaded.reduce((acc, x) => acc + rowHeadH + x.dstTileH + pad, 0);
  const canvas = document.createElement("canvas");
  canvas.width = totalW; canvas.height = totalH;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#11151c"; ctx.fillRect(0, 0, totalW, totalH);
  ctx.fillStyle = "#f3f4f6"; ctx.font = "600 15px ui-sans-serif, system-ui, sans-serif";
  ctx.fillText(title, pad, 22);
  ctx.fillStyle = "#9ca3af"; ctx.font = "400 11px ui-monospace, monospace";
  ctx.fillText("Columns: 1 Before (mid 33%) | 2 After (mid 33%) | 3–8 After handoff window (-50, -33.3, -16.7, last, +2, +16.7 ms)", pad, 38);

  const sliceTile = (img, srcTileH, idx) => {
    const c = idx % 4, r = Math.floor(idx / 4);
    return { x: 12 + c * 372, y: 60 + r * (srcTileH + 32), w: 360, h: srcTileH + 20 };
  };

  let y = headerH + pad;
  for (const item of loaded) {
    const { row, bStrip, aStrip, hStrip, srcTileH, dstTileH } = item;
    ctx.fillStyle = "#1b222e"; ctx.fillRect(pad, y, totalW - pad * 2, rowHeadH);
    ctx.fillStyle = "#e5e7eb"; ctx.font = "600 11.5px ui-monospace, monospace";
    ctx.fillText(row.heading, pad + 8, y + 16);
    y += rowHeadH;
    const draw = (img, idx, col, badge) => {
      const dx = pad + col * (tileW + pad);
      ctx.fillStyle = "#0b0e13"; ctx.fillRect(dx, y, tileW, dstTileH);
      if (img) {
        const s = sliceTile(img, srcTileH, idx);
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, s.x, s.y, s.w, s.h, dx, y, tileW, dstTileH);
      } else {
        ctx.fillStyle = "#6b7280"; ctx.font = "11px ui-monospace, monospace";
        ctx.fillText("n/a", dx + 10, y + 20);
      }
      if (badge) {
        ctx.fillStyle = "rgba(17,24,39,0.78)"; ctx.fillRect(dx + tileW - 48, y + 1, 47, 13);
        ctx.fillStyle = "#93c5fd"; ctx.font = "600 9px ui-monospace, monospace";
        ctx.fillText(badge, dx + tileW - 45, y + 10);
      }
      ctx.strokeStyle = col === 5 ? "#f59e0b" : "#2d3542";
      ctx.lineWidth = col === 5 ? 1.5 : 1;
      ctx.strokeRect(dx + 0.5, y + 0.5, tileW - 1, dstTileH - 1);
    };
    // Index 5 = 33% in STRIP_PERCENTS [0,4,8,16,25,33,...]
    draw(bStrip, 5, 0, "BEFORE");
    draw(aStrip, 5, 1, "AFTER");
    for (let i = 0; i < 6; i++) draw(hStrip, i, 2 + i, i === 3 ? "LAST" : "");
    bStrip?.close(); aStrip?.close(); hStrip?.close();
    y += dstTileH + pad;
  }
  const blob = await new Promise(r => canvas.toBlob(r, "image/png"));
  await fetch("/out", { method: "POST", body: await blob.arrayBuffer() });
  return { width: canvas.width, height: canvas.height };
};
window.ready = true;
</script>`

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const chromePath = CHROME_CANDIDATES.find(p => p && existsSync(p))
  if (!chromePath) throw new Error("Chrome not found")
  const bMap = loadReportMap(opts.before)
  const aMap = loadReportMap(opts.after)
  const files = new Map()
  const addFile = (key, path) => { if (path && existsSync(path)) { files.set(key, readFileSync(path)); return key } return null }

  const rows = opts.targets.map(label => {
    const b = bMap.get(label), a = aMap.get(label)
    const beforeStrip = addFile(`b-${label}`, opts.before ? join(opts.before, `${label}-strip.png`) : null)
    const afterStrip = addFile(`a-${label}`, findInDirs(opts.after, `${label}-strip.png`))
    const afterHandoff = addFile(`h-${label}`, findInDirs(opts.after, `${label}-handoff-6.png`))
    const bR6 = b?.readability ? `${b.readability.ink50?.maxUnreadableMs ?? b.readability.maxUnreadableMs}ms` : "?"
    const aR6 = a?.readability ? `${a.readability.ink50?.maxUnreadableMs ?? a.readability.maxUnreadableMs}ms` : "?"
    const aR7 = a?.readability ? `${a.readability.ink50?.allReadableAtPct ?? a.readability.allReadableAtPct}%` : "?"
    const ed = a?.endDiff
    const c8 = ed ? `lastEff=${ed.lastVisibleEffectMs}ms last=${ed.lastVisibleVsLive?.maxChannelDiff}[raw=${ed.lastVisibleVsLive?.rawMaxChannelDiff ?? ed.lastVisibleVsLive?.maxChannelDiff}] -16.7=${ed.prev16msVsLive?.maxChannelDiff} noise=${ed.excludedStaticNoisePixels?.count ?? 0}px ${ed.pass ? "PASS" : "FAIL"}` : ""
    return { label, beforeStrip, afterStrip, afterHandoff, heading: `${label}  |  unread(ink50): ${bR6} -> ${aR6}  |  ready: ${aR7}  |  ${c8}` }
  })

  let outBuf = null
  const server = http.createServer((req, res) => {
    const url = (req.url || "/").split("?")[0]
    if (url.startsWith("/f/")) {
      const k = decodeURIComponent(url.slice(3))
      const buf = files.get(k)
      if (!buf) { res.writeHead(404).end(); return }
      res.writeHead(200, { "content-type": "image/png" }).end(buf); return
    }
    if (url === "/out" && req.method === "POST") {
      const chunks = []
      req.on("data", c => chunks.push(c))
      req.on("end", () => { outBuf = Buffer.concat(chunks); res.writeHead(200).end("ok") }); return
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(HTML)
  })
  await new Promise(r => server.listen(0, "127.0.0.1", r))
  const profile = mkdtempSync(join(tmpdir(), "motion-sheet-"))
  const chrome = spawn(chromePath, [
    "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--no-first-run",
    `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] })
  const exited = new Promise(done => { chrome.once("exit", done); chrome.once("error", done) })
  try {
    const ws = await new Promise((res, rej) => {
      let s = ""; chrome.stderr.on("data", c => { s += c; const m = s.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]) })
      chrome.once("error", rej)
    })
    const targets = await (await fetch(`http://${new URL(ws).host}/json/list`)).json()
    const sock = new WebSocket(targets.find(t => t.type === "page").webSocketDebuggerUrl)
    await new Promise(r => { sock.onopen = r })
    let id = 0; const wait = new Map()
    sock.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.rej(m.error) : w.res(m.result) } }
    const send = (m, p = {}) => new Promise((res, rej) => { const i = ++id; wait.set(i, { res, rej }); sock.send(JSON.stringify({ id: i, method: m, params: p })) })
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` })
    for (const end = Date.now() + 20_000; ;) {
      const { result } = await send("Runtime.evaluate", { expression: "Boolean(window.ready)", returnByValue: true }).catch(() => ({ result: { value: false } }))
      if (result?.value) break
      if (Date.now() > end) throw new Error("Review sheet compositor timeout")
      await new Promise(r => setTimeout(r, 50))
    }
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression: `window.compose(${JSON.stringify({ title: opts.title, maxWidth: opts.maxWidth, rows })})`,
      awaitPromise: true, returnByValue: true,
    })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    mkdirSync(dirname(opts.out), { recursive: true })
    writeFileSync(opts.out, outBuf)
    console.log(`[motion-review-sheet] wrote ${opts.out} (${result.value.width}x${result.value.height}, ${rows.length} rows)`)
    sock.close()
  } finally {
    server.close(); chrome.kill("SIGKILL"); await exited
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5 }) } catch {}
  }
}

main().catch(e => { console.error(e); process.exit(1) })
