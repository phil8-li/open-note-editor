/**
 * Local HTTP server for AI Note Review (default http://127.0.0.1:4105).
 */
import http from "node:http"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createMemoryTransport } from "@phil8-li/open-resumable-chat-stream"
import { buildEditPlan, createFileReviewStore, createReviewApp, createReviewStore } from "./app.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const pub = join(here, "..", "public")
const PORT = Number(process.env.PORT || 4105)
const USE_MEMORY = process.argv.includes("--memory")
const STATE_PATH = join(here, "..", ".state", "review-store.json")
const files = {
  "/": [readFileSync(join(pub, "index.html")), "text/html; charset=utf-8"],
  "/index.html": [readFileSync(join(pub, "index.html")), "text/html; charset=utf-8"],
  "/styles.css": [readFileSync(join(pub, "styles.css")), "text/css; charset=utf-8"],
  "/client.js": [readFileSync(join(pub, "client.js")), "application/javascript; charset=utf-8"],
}

let seed = 1, streaming = false, peerEditCount = 0, lastStreamError = null
let store = USE_MEMORY ? createReviewStore() : createFileReviewStore(STATE_PATH)
let plan = buildEditPlan(seed)
let app = await createReviewApp({ seed, storage: store })

async function readJson(req) {
  let raw = ""
  for await (const chunk of req) raw += chunk
  return raw ? JSON.parse(raw) : {}
}

function startLiveStream({ withFault = false, delayMs = 70, stopAfter = Infinity } = {}) {
  if (streaming || app.streamEnded) return
  streaming = true
  lastStreamError = null
  const faults = withFault ? [{ stream: plan.stream, sequence: 3, type: "disconnect" }, { stream: plan.stream, sequence: 5, type: "duplicate" }] : []
  const tx = createMemoryTransport({ frames: plan.frames, faults, split: "mid-utf8", chunkBytes: 18, seed, epoch: plan.epoch, networkDelayMs: delayMs })
  void app.streamFrames((c, s) => tx.connect(c, s), {
    stopAfter,
    onResyncSnapshot: async () => ({ frames: plan.frames.slice(0, -1), cursor: { stream: plan.stream, afterSequence: plan.frames.length - 1, epoch: plan.epoch } }),
  }).catch(err => { lastStreamError = err?.message ?? String(err) }).finally(() => { streaming = false })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const send = (code, data, type = "application/json; charset=utf-8") => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store" })
    res.end(typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data))
  }
  if (req.method === "GET" && files[url.pathname]) return send(200, files[url.pathname][0], files[url.pathname][1])
  try {
    const body = req.method === "POST" ? await readJson(req) : {}
    const statePayload = () => {
      const snap = app.snapshotView()
      return { ...snap, streaming, ...(lastStreamError ? { srSummary: `Stream error: ${lastStreamError}` } : {}) }
    }
    const out = () => send(200, statePayload())
    const checkStaleHunk = () => {
      if (!body.proposalId) return false
      const expected = app.ownerProposalIdOf(body.id)
      if (expected !== body.proposalId) {
        send(409, { error: "The review changed. Refreshed the latest changes.", stale: true, state: statePayload() })
        return true
      }
      return false
    }
    if (url.pathname === "/api/state") return out()
    if (url.pathname === "/api/start") { startLiveStream({ withFault: Boolean(body.withFault), delayMs: body.delayMs ?? 70, stopAfter: body.stopAfter ?? Infinity }); return out() }
    if (url.pathname === "/api/accept") { if (checkStaleHunk()) return; await app.accept([body.id]); await app.syncAll(); return out() }
    if (url.pathname === "/api/reject") { if (checkStaleHunk()) return; await app.reject([body.id]); return out() }
    if (url.pathname === "/api/accept-all") {
      if (body.proposalId && (body.proposalId !== app.proposal.id || (body.revision !== undefined && body.revision !== app.revision))) {
        return send(409, { error: "The review changed. Refreshed the latest changes.", stale: true, state: statePayload() })
      }
      await app.acceptAll(); await app.syncAll(); return out()
    }
    if (url.pathname === "/api/undo") { await app.undo(); await app.syncAll(); return out() }
    if (url.pathname === "/api/redo") { await app.redo(); await app.syncAll(); return out() }
    if (url.pathname === "/api/cancel") { await app.cancelStream(); return out() }
    if (url.pathname === "/api/request-new") { if (checkStaleHunk()) return; await app.requestNew(body.id); return out() }
    if (url.pathname === "/api/peer-edit") {
      peerEditCount++
      if (body.conflict) {
        if (app.peerView.state.doc.textContent.includes("Friday")) await app.editAsPeer([{ type: "replaceText", id: "summary", from: 21, to: 27, expect: "Friday", text: "Wednesday" }])
        else await app.editAsPeer([{ type: "replaceText", id: "deprecated-note", from: 0, to: 10, expect: "Draft note", text: "Peer kept note" }])
      } else {
        const closing = app.snapshotView().blocks.find(b => b.id === "closing-body")
        const len = closing ? closing.content.map(c => c.text ?? "").join("").length : 0
        await app.editAsPeer([{ type: "replaceText", id: "closing-body", from: len, to: len, expect: "", text: ` [Peer note #${peerEditCount}]` }])
      }
      await app.syncAll(); return out()
    }
    if (url.pathname === "/api/peer-online") { app.setPeerOnline(Boolean(body.online)); if (body.online) await app.syncAll(); return out() }
    if (url.pathname === "/api/reload") { await app.reload(); if (!app.streamEnded && app.streamCursor.afterSequence > 0) startLiveStream({ delayMs: 60 }); return out() }
    if (url.pathname === "/api/reset") {
      await app.close(); seed = Number(body.seed || 1); peerEditCount = 0; lastStreamError = null
      store = USE_MEMORY ? createReviewStore() : (store.clear?.(), store)
      plan = buildEditPlan(seed); app = await createReviewApp({ seed, storage: store }); streaming = false; return out()
    }
    return send(404, { error: "Not found" })
  } catch (err) { return send(400, { error: err?.message ?? String(err) }) }
})

server.listen(PORT, "127.0.0.1", () => console.log(`AI Note Review running at http://127.0.0.1:${PORT}`))
const shutdown = async () => { await app.close(); server.close(() => process.exit(0)) }
process.on("SIGINT", shutdown); process.on("SIGTERM", shutdown)
