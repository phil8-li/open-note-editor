/**
 * Browser client for AI Note Review. Vanilla JS, keyboard operable,
 * patches hunk cards in place so focus & Space activation survive streaming polls.
 */
const $ = id => document.getElementById(id)
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n }
const inlineText = v => typeof v === "string" ? v : Array.isArray(v) ? v.map(c => (typeof c === "string" ? c : c?.text ?? "")).join("") : v && typeof v === "object" && "content" in v ? inlineText(v.content) : ""
let state = null, noteMode = "preview", lastAnnounced = "", pollTimer = null, lastDocKey = ""
const cardNodes = new Map()

const announce = msg => { if (msg && msg !== lastAnnounced) { lastAnnounced = msg; $("sr-status").textContent = msg } }

const post = async (path, body = {}) => {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({ error: `Request failed (HTTP ${res.status}).` }))
  if (!res.ok) {
    if (data?.state) { state = data.state; render(); schedulePoll() }
    else await loadState()
    announce(data?.error || `Request failed (HTTP ${res.status}).`)
    return
  }
  state = data; render(); schedulePoll()
}

function renderDoc() {
  const blocks = noteMode === "preview" ? state.previewBlocks : state.blocks
  const docKey = `${noteMode}:${JSON.stringify(blocks)}:${JSON.stringify(state.blocks)}`
  if (docKey === lastDocKey) return
  lastDocKey = docKey
  const host = $("note-doc"), savedJson = new Map(state.blocks.map(b => [b.id, JSON.stringify(b)]))
  host.innerHTML = ""
  for (const b of blocks) {
    const wrap = el("div", `doc-block${noteMode === "preview" && savedJson.get(b.id) !== JSON.stringify(b) ? " changed" : ""}`)
    if (b.type === "heading") wrap.appendChild(el(b.props?.level === 1 ? "h1" : "h2", "", inlineText(b.content)))
    else if (b.type === "bulletListItem") wrap.appendChild(el("p", "bullet", inlineText(b.content)))
    else if (b.type === "table" && b.content?.rows) {
      const sc = el("div", "doc-table-wrap"), tbl = el("table", "doc-table")
      for (const row of b.content.rows) {
        const tr = el("tr")
        for (const cell of row.cells ?? []) tr.appendChild(el("td", "", inlineText(cell)))
        tbl.appendChild(tr)
      }
      sc.appendChild(tbl); wrap.appendChild(sc)
    } else wrap.appendChild(el("p", "", inlineText(b.content)))
    host.appendChild(wrap)
  }
}

function createCard(id) {
  const li = el("li", "hunk-card")
  li.tabIndex = 0; li.dataset.hunkId = id
  const head = el("div", "hunk-head"), title = el("h3", "hunk-title"), badge = el("span", "pill")
  head.append(title, badge)
  const meta = el("div", "hunk-meta"), diff = el("div", "diff-box")
  const conflictBox = el("div", "conflict-box"), conflictText = el("span", ""), reqBtn = el("button", "btn btn-sm", "Request new")
  reqBtn.type = "button"
  reqBtn.addEventListener("click", () => post("/api/request-new", { id: li.dataset.hunkId, proposalId: li.dataset.proposalId }))
  conflictBox.hidden = true; conflictBox.append(conflictText, reqBtn)
  const actions = el("div", "hunk-actions")
  const acc = el("button", "btn btn-sm btn-primary", "Accept")
  acc.type = "button"
  acc.addEventListener("click", () => post("/api/accept", { id: li.dataset.hunkId, proposalId: li.dataset.proposalId }))
  const rej = el("button", "btn btn-sm", "Refuse")
  rej.type = "button"
  rej.addEventListener("click", () => post("/api/reject", { id: li.dataset.hunkId, proposalId: li.dataset.proposalId }))
  actions.append(acc, rej)
  li.append(head, meta, diff, conflictBox, actions)
  return { li, title, badge, meta, diff, conflictBox, conflictText, reqBtn, acc, rej, tokensKey: "" }
}

function renderHunks() {
  const list = $("hunk-list")
  const errBox = $("stream-errors")
  if (state.streamErrors?.length) {
    errBox.hidden = false
    errBox.textContent = state.streamErrors.map(e => `Skipped ${e.title} (${e.code}): ${e.message}`).join(" · ")
  } else { errBox.hidden = true; errBox.textContent = "" }

  $("changes-count").textContent = `${state.hunks.length} changes · ${state.hunks.filter(h => h.status === "pending").length} open`
  if (!state.hunks.length) {
    cardNodes.clear(); list.innerHTML = ""
    list.appendChild(el("li", "empty-state", "Press Start review to stream the assistant's edit plan."))
    return
  }
  const empty = list.querySelector(".empty-state"); if (empty) empty.remove()
  const closed = state.proposalStatus === "cancelled" || state.reviewPhase === "failed"
  const keepIds = new Set(state.hunks.map(h => h.id))
  for (const [id, entry] of cardNodes) if (!keepIds.has(id)) { entry.li.remove(); cardNodes.delete(id) }

  state.hunks.forEach((h, idx) => {
    let c = cardNodes.get(h.id)
    if (!c) { c = createCard(h.id); cardNodes.set(h.id, c) }
    c.li.dataset.proposalId = h.proposalId
    const cls = `hunk-card${h.conflict ? " is-conflict" : ""}${h.status === "accepted" ? " is-accepted" : ""}${h.status === "rejected" ? " is-rejected" : ""}${h.status === "undone" ? " is-undone" : ""}`
    if (c.li.className !== cls) c.li.className = cls

    const tText = `${h.id.toUpperCase()} · ${h.title}`
    if (c.title.textContent !== tText) c.title.textContent = tText
    const badgeCls = h.conflict ? "pill-warn" : h.status === "accepted" ? "pill-pos" : h.status === "rejected" ? "pill-alert" : h.status === "undone" ? "pill-muted" : h.open ? "pill-warn" : "pill-muted"
    const badgeTxt = h.conflict ? "Conflict" : h.open ? "Streaming" : h.status === "pending" ? "Open" : h.status === "accepted" ? "Accepted" : h.status === "undone" ? "Undone" : "Refused"
    if (c.badge.className !== `pill ${badgeCls}`) c.badge.className = `pill ${badgeCls}`
    if (c.badge.textContent !== badgeTxt) c.badge.textContent = badgeTxt

    const metaTxt = `${h.kind} · Source: ${h.source?.title ?? "Assistant"}`
    if (c.meta.textContent !== metaTxt) c.meta.textContent = metaTxt

    const tKey = JSON.stringify(h.tokens)
    if (c.tokensKey !== tKey) {
      c.tokensKey = tKey
      c.diff.innerHTML = ""
      for (const tok of h.tokens) c.diff.appendChild(tok.kind === "del" ? el("del", "", tok.text) : tok.kind === "add" ? el("ins", "", tok.text) : document.createTextNode(tok.text))
    }

    const showConflict = Boolean(h.conflict && h.status === "pending" && !closed)
    const showUndoneNote = h.status === "undone" && !closed
    const hideBox = !(showConflict || showUndoneNote)
    c.acc.disabled = h.status !== "pending" || h.open || Boolean(h.conflict) || closed
    c.rej.disabled = h.status !== "pending" || closed
    if (hideBox && c.conflictBox.contains(document.activeElement)) {
      if (!c.acc.disabled) c.acc.focus()
      else c.li.focus()
    }
    c.conflictBox.hidden = hideBox
    if (showConflict) {
      c.conflictText.textContent = `${h.conflict.reason}: ${h.conflict.explanation}`
      c.reqBtn.hidden = false
    } else if (showUndoneNote) {
      c.conflictText.textContent = state.canRedo ? "Undone. Use Redo to restore, or request a new change." : "Undone. Request a new change to apply it again."
      c.reqBtn.hidden = false
    }

    if (list.children[idx] !== c.li) list.insertBefore(c.li, list.children[idx] ?? null)
  })
}

function render() {
  if (!state) return
  const pill = $("status-pill"), phase = state.reviewPhase ?? state.proposalStatus
  pill.textContent = state.streaming ? `Streaming (${state.hunks.length}/5)` : phase === "ready" ? "Ready" : phase === "failed" ? "Failed" : phase === "cancelled" ? "Cancelled" : "Idle"
  pill.className = `pill ${state.streaming ? "pill-warn" : phase === "ready" ? "pill-pos" : (phase === "cancelled" || phase === "failed") ? "pill-alert" : ""}`
  $("sync-pill").textContent = `Sync: ${state.sync.phase} · Peer: ${state.peerOnline ? "online" : "offline"}`
  $("btn-peer-online").textContent = state.peerOnline ? "Peer: Online" : "Peer: Offline"

  const startBtn = $("btn-start")
  const canRetry = phase === "failed" || phase === "cancelled"
  startBtn.textContent = canRetry ? "Start new review" : "Start review"
  const nextStartDisabled = state.streaming || (Boolean(state.streamEnded) && !canRetry)
  if (nextStartDisabled && document.activeElement === startBtn) $("note-doc").focus()
  startBtn.disabled = nextStartDisabled

  $("btn-accept-all").disabled = state.streaming || phase !== "ready" || !state.hunks.some(h => h.status === "pending" && !h.conflict)
  $("btn-undo").disabled = !state.canUndo
  $("btn-undo").title = !state.canUndo && state.historyClearedByReload ? "Undo history does not survive a page reload." : ""
  $("btn-redo").disabled = !state.canRedo

  // Announce concise milestones only, never per-word deltas during streaming.
  const nextSr = state.streaming ? "Streaming assistant edit plan." : state.srSummary
  announce(nextSr)
  renderDoc(); renderHunks()
}

const schedulePoll = () => { clearTimeout(pollTimer); if (state?.streaming) pollTimer = setTimeout(loadState, 120) }
const loadState = async () => {
  const res = await fetch("/api/state")
  if (!res.ok) return
  state = await res.json(); render(); schedulePoll()
}

for (const [id, fn] of [
  ["btn-start", async () => {
    const phase = state?.reviewPhase ?? state?.proposalStatus
    if (phase === "failed" || phase === "cancelled") await post("/api/reset")
    await post("/api/start")
  }],
  ["btn-fault-stream", () => post("/api/start", { withFault: true })],
  ["btn-accept-all", () => post("/api/accept-all", { proposalId: state?.proposalId, revision: state?.revision })],
  ["btn-undo", () => post("/api/undo")], ["btn-redo", () => post("/api/redo")],
  ["btn-cancel", () => post("/api/cancel")], ["btn-peer-safe", () => post("/api/peer-edit", { conflict: false })],
  ["btn-peer-conflict", () => post("/api/peer-edit", { conflict: true })],
  ["btn-peer-online", () => post("/api/peer-online", { online: !state?.peerOnline })],
  ["btn-reload", () => post("/api/reload")], ["btn-reset", () => post("/api/reset")],
]) $(id).addEventListener("click", fn)

$("btn-theme").addEventListener("click", () => {
  const dark = document.documentElement.classList.toggle("dark")
  $("btn-theme").textContent = dark ? "Light" : "Dark"; $("btn-theme").setAttribute("aria-pressed", String(dark))
})
const setSeg = (active, other, fn) => {
  $(active).classList.add("active"); $(other).classList.remove("active")
  $(active).setAttribute("aria-pressed", "true"); $(other).setAttribute("aria-pressed", "false"); fn()
}
$("mode-preview").addEventListener("click", () => setSeg("mode-preview", "mode-saved", () => { noteMode = "preview"; renderDoc() }))
$("mode-saved").addEventListener("click", () => setSeg("mode-saved", "mode-preview", () => { noteMode = "saved"; renderDoc() }))
$("tab-changes").addEventListener("click", () => setSeg("tab-changes", "tab-note", () => { document.querySelector(".workspace").dataset.mobilePane = "changes" }))
$("tab-note").addEventListener("click", () => setSeg("tab-note", "tab-changes", () => { document.querySelector(".workspace").dataset.mobilePane = "note" }))

document.addEventListener("keydown", e => {
  if (e.target.matches("input, textarea, select")) return
  const cards = [...document.querySelectorAll(".hunk-card")], cur = cards.indexOf(document.activeElement?.closest?.(".hunk-card"))
  if ((e.key === "j" || e.key === "ArrowDown") && cards.length) { e.preventDefault(); cards[Math.min(cards.length - 1, cur + 1)].focus() }
  else if ((e.key === "k" || e.key === "ArrowUp") && cards.length) { e.preventDefault(); cards[Math.max(0, cur - 1)].focus() }
  else if (e.key === "a" && cur >= 0) { const b = cards[cur].querySelector(".btn-primary"); if (b && !b.disabled) b.click() }
  else if (e.key === "r" && cur >= 0) { const b = cards[cur].querySelectorAll(".hunk-actions button")[1]; if (b && !b.disabled) b.click() }
  else if (e.key === "u" && !e.shiftKey && !$("btn-undo").disabled) $("btn-undo").click()
  else if (e.key === "U" && e.shiftKey && !$("btn-redo").disabled) $("btn-redo").click()
})

if (new URLSearchParams(location.search).get("theme") === "dark") $("btn-theme").click()
loadState()
