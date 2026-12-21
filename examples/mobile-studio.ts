/**
 * Interactive Hardware Preview Studio (separate entry: zero bytes on the editor's initial bundle).
 * Live iframes of the real demo inside titanium iPhone 18 Pro / iPhone Duo frames. Fold / Unfold
 * resizes the SAME Duo iframe between 466×678 and 890×626, so the note, caret, undo history and
 * voice state visibly survive the posture change. Light / Dark, a simulated iOS keyboard, hinge
 * and safe-area guides, and a fullscreen link drive the app through same-origin postMessage.
 */
import "./mobile-studio.css"

type Posture = "iphone-18-pro" | "duo-closed" | "duo-open"
type Mode = "18pro" | "folded" | "unfolded" | "all"
type Geometry = { width: number; height: number; safeTop: number; safeBottom: number; corner: number; bezel: number }

const GEOMETRY: Record<Posture, Geometry> = {
  "iphone-18-pro": { width: 402, height: 874, safeTop: 62, safeBottom: 34, corner: 62, bezel: 13 },
  "duo-closed": { width: 466, height: 678, safeTop: 54, safeBottom: 24, corner: 46, bezel: 12 },
  "duo-open": { width: 890, height: 626, safeTop: 24, safeBottom: 20, corner: 32, bezel: 12 },
}
const KEYBOARD_HEIGHT = 302
const FOLD_MS = 760

const params = new URLSearchParams(location.search)
const state = {
  mode: (["18pro", "folded", "unfolded", "all"].includes(params.get("device") ?? "") ? params.get("device") : "all") as Mode,
  theme: (params.get("theme") === "dark" ? "dark" : "light") as "light" | "dark",
  keyboard: params.get("keyboard") === "1",
  hinge: params.get("hinge") !== "0",
  safe: params.get("safe") === "1",
  duoPosture: (params.get("device") === "unfolded" ? "duo-open" : "duo-closed") as Posture,
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]) => {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") el.className = value
    else el.setAttribute(key, value)
  }
  el.append(...children)
  return el
}
const svg = (markup: string) => {
  const span = document.createElement("span")
  span.className = "st-svg"
  span.innerHTML = markup
  return span
}

const appUrl = (posture: Posture, theme = state.theme) => {
  const g = GEOMETRY[posture]
  return `./index.html?posture=${posture}&theme=${theme}&sat=${g.safeTop}&sab=${g.safeBottom}`
}

// ---- Device frame ---------------------------------------------------------------------------------

class Device {
  readonly root: HTMLElement
  readonly screen: HTMLElement
  readonly frame: HTMLIFrameElement
  private readonly keyboardEl: HTMLElement
  posture: Posture

  constructor(posture: Posture, readonly name: string) {
    this.posture = posture
    this.frame = h("iframe", { title: `${name} live preview`, src: appUrl(posture), loading: "eager" }) as HTMLIFrameElement
    this.keyboardEl = h("div", { class: "st-keyboards" }, keyboard(), splitKeyboard())
    this.screen = h("div", { class: "st-screen" },
      this.frame,
      statusBar(),
      h("div", { class: "st-island", "aria-hidden": "true" }),
      h("div", { class: "st-guide-safe st-guide-top", "aria-hidden": "true" }, h("span", {}, "")),
      h("div", { class: "st-guide-safe st-guide-bottom", "aria-hidden": "true" }, h("span", {}, "")),
      h("div", { class: "st-guide-hinge", "aria-hidden": "true" }, h("span", {}, "Hinge · 437–453 pt")),
      this.keyboardEl,
      h("div", { class: "st-home", "aria-hidden": "true" }),
    )
    this.root = h("figure", { class: "st-device", "data-device-frame": "" },
      h("div", { class: "st-scale" },
        h("div", { class: "st-bezel" }, h("span", { class: "st-button st-button-action" }), h("span", { class: "st-button st-button-up" }),
          h("span", { class: "st-button st-button-down" }), h("span", { class: "st-button st-button-power" }), this.screen)),
      h("figcaption", { class: "st-caption" }),
    )
    this.frame.addEventListener("load", () => this.sync())
    this.apply(posture, false)
  }

  /** Lays the frame out at `scale`; geometry changes animate when `animate` is true. */
  apply(posture: Posture, animate = true) {
    this.posture = posture
    const g = GEOMETRY[posture]
    this.root.dataset.posture = posture
    this.root.toggleAttribute("data-animate", animate)
    this.root.style.setProperty("--w", `${g.width}px`)
    this.root.style.setProperty("--h", `${g.height}px`)
    this.root.style.setProperty("--corner", `${g.corner}px`)
    this.root.style.setProperty("--bezel", `${g.bezel}px`)
    this.root.style.setProperty("--sat", `${g.safeTop}px`)
    this.root.style.setProperty("--sab", `${g.safeBottom}px`)
    const [top, bottom] = this.screen.querySelectorAll<HTMLElement>(".st-guide-safe span")
    top.textContent = `Safe area · ${g.safeTop} pt`
    bottom.textContent = `${g.safeBottom} pt`
    const caption = this.root.querySelector("figcaption")!
    caption.textContent = `${this.name} · ${g.width} × ${g.height} pt`
  }

  setScale(scale: number) { this.root.style.setProperty("--s", String(scale)) }

  outer(posture = this.posture) {
    const g = GEOMETRY[posture]
    return { width: g.width + g.bezel * 2, height: g.height + g.bezel * 2 }
  }

  post(message: Record<string, unknown>) {
    this.frame.contentWindow?.postMessage({ type: "one-mobile-preview", ...message }, location.origin)
  }

  /** Pushes the current posture, theme and keyboard into the live app. */
  sync() {
    const g = GEOMETRY[this.posture]
    this.post({ posture: this.posture, safeTop: g.safeTop, safeBottom: g.safeBottom, theme: state.theme, keyboard: state.keyboard ? KEYBOARD_HEIGHT : 0 })
  }
}

function statusBar() {
  const icons = svg(`<svg width="78" height="14" viewBox="0 0 78 14" fill="currentColor" aria-hidden="true">
    <rect x="0" y="9" width="3.2" height="4.5" rx="1"/><rect x="4.8" y="6.5" width="3.2" height="7" rx="1"/><rect x="9.6" y="4" width="3.2" height="9.5" rx="1"/><rect x="14.4" y="1.5" width="3.2" height="12" rx="1"/>
    <path d="M30.5 3.2a10.6 10.6 0 0 1 7.5 3.1l1.2-1.2a12.3 12.3 0 0 0-17.4 0l1.2 1.2a10.6 10.6 0 0 1 7.5-3.1Zm0 3.6a7 7 0 0 1 5 2l1.2-1.2a8.7 8.7 0 0 0-12.4 0l1.2 1.2a7 7 0 0 1 5-2Zm0 3.6a3.4 3.4 0 0 1 2.4 1l-2.4 2.4-2.4-2.4a3.4 3.4 0 0 1 2.4-1Z"/>
    <rect x="47.5" y="1.5" width="25" height="11.5" rx="3.6" fill="none" stroke="currentColor" stroke-opacity=".4"/><rect x="49.5" y="3.5" width="18" height="7.5" rx="2"/><path d="M74.2 5.4v3.7a2 2 0 0 0 0-3.7Z" fill-opacity=".45"/>
  </svg>`)
  return h("div", { class: "st-status", "aria-hidden": "true" }, h("span", { class: "st-time" }, "9:41"), icons)
}

const key = (label: string, cls = "") => h("span", { class: `st-key${cls ? ` ${cls}` : ""}` }, label)

/**
 * Unfolded Duo: a thumb-split keyboard. Each half sits on its own panel, and nothing is drawn in
 * the 437..453pt hinge column.
 */
function splitKeyboard() {
  const half = (rows: (HTMLElement[])[]) => h("div", { class: "st-khalf" }, ...rows.map(keys => h("div", { class: "st-krow" }, ...keys)))
  const letters = (text: string) => text.split("").map(c => key(c))
  return h("div", { class: "st-keyboard st-keyboard-split", "aria-hidden": "true" },
    half([letters("qwert"), letters("asdfg"), [key("⇧", "st-key-fn st-key-wide"), ...letters("zxcv")], [key("123", "st-key-fn"), key("☺", "st-key-fn"), key("space", "st-key-space")]]),
    h("div", { class: "st-khinge" }),
    half([letters("yuiop"), [...letters("hjkl"), key("’", "st-key-fn")], [...letters("bnm"), key("⌫", "st-key-fn st-key-wide")], [key("space", "st-key-space"), key("return", "st-key-fn st-key-return")]]),
  )
}

function keyboard() {
  const row = (keys: string[], cls = "") => h("div", { class: `st-krow ${cls}` }, ...keys.map(k => h("span", { class: `st-key${k.length > 1 ? " st-key-fn" : ""}` }, k)))
  return h("div", { class: "st-keyboard st-keyboard-full", "aria-hidden": "true" },
    h("div", { class: "st-kpredict" }, h("span", {}, "“note”"), h("span", {}, "notes"), h("span", {}, "noted")),
    row("qwertyuiop".split("")),
    row("asdfghjkl".split(""), "st-krow-mid"),
    h("div", { class: "st-krow" }, h("span", { class: "st-key st-key-fn st-key-wide" }, "⇧"), ...("zxcvbnm".split("").map(k => h("span", { class: "st-key" }, k))), h("span", { class: "st-key st-key-fn st-key-wide" }, "⌫")),
    h("div", { class: "st-krow" }, h("span", { class: "st-key st-key-fn st-key-123" }, "123"), h("span", { class: "st-key st-key-fn st-key-emoji" }, "☺"),
      h("span", { class: "st-key st-key-space" }, "space"), h("span", { class: "st-key st-key-fn st-key-return" }, "return")),
    h("div", { class: "st-kbottom" }, svg(`<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>`),
      svg(`<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>`)),
  )
}

// ---- Studio shell ----------------------------------------------------------------------------------

const root = document.getElementById("studio")!
const stage = h("main", { class: "st-stage", "aria-label": "Device previews" })
const pro = new Device("iphone-18-pro", "iPhone 18 Pro")
const duo = new Device(state.duoPosture, "iPhone Duo")
let open: Device | null = null

const segButton = (value: string, label: string, group: string) => h("button", { type: "button", class: "st-seg-btn", "data-value": value, "data-group": group }, label)
const toggle = (key: "keyboard" | "hinge" | "safe", label: string, icon: string) =>
  h("button", { type: "button", class: "st-toggle", "data-toggle": key, "aria-pressed": String(state[key]), title: `${label} guide` }, svg(icon), h("span", {}, label))

const deviceSeg = h("div", { class: "st-seg", role: "group", "aria-label": "Device" },
  segButton("18pro", "iPhone 18 Pro", "mode"), segButton("folded", "Duo · Folded", "mode"), segButton("unfolded", "Duo · Unfolded", "mode"), segButton("all", "All 3", "mode"))
const themeSeg = h("div", { class: "st-seg", role: "group", "aria-label": "Appearance" }, segButton("light", "Light", "theme"), segButton("dark", "Dark", "theme"))
const foldButton = h("button", { type: "button", class: "st-fold", "data-action": "fold" },
  svg(`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v16M4 7l8-3 8 3v13l-8-3-8 3Z"/></svg>`), h("span", {}, "Unfold"))
const fullscreen = h("a", { class: "st-link", target: "_blank", rel: "noopener", "data-action": "fullscreen" },
  h("span", {}, "Fullscreen"), svg(`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>`))

root.append(
  h("header", { class: "st-bar" },
    h("div", { class: "st-brand" }, h("strong", {}, "Open Note Editor"), h("span", {}, "Hardware Preview Studio")),
    deviceSeg,
    h("div", { class: "st-controls" }, foldButton, themeSeg,
      toggle("keyboard", "Keyboard", `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6 10h.01M9 10h.01M12 10h.01M15 10h.01M18 10h.01M8 14h8"/></svg>`),
      toggle("hinge", "Hinge", `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M12 5v14" stroke-dasharray="2 2.5"/></svg>`),
      toggle("safe", "Safe area", `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="6" y="2.5" width="12" height="19" rx="3"/><path d="M6 6.5h12M6 17.5h12"/></svg>`),
      fullscreen),
  ),
  stage,
)

function fit() {
  const bar = root.querySelector<HTMLElement>(".st-bar")!.offsetHeight
  const availW = window.innerWidth - 64
  const availH = window.innerHeight - bar - 84
  const visible = devicesFor(state.mode)
  const sizes = visible.map(({ device, posture }) => device.outer(posture))
  const gap = 56
  const totalW = sizes.reduce((sum, size) => sum + size.width, 0) + gap * (sizes.length - 1)
  const maxH = Math.max(...sizes.map(size => size.height))
  const scale = Math.min(1, availW / totalW, availH / maxH)
  stage.style.setProperty("--gap", `${gap * scale}px`)
  for (const { device } of visible) device.setScale(Number(scale.toFixed(4)))
}

function devicesFor(mode: Mode): { device: Device; posture: Posture }[] {
  if (mode === "18pro") return [{ device: pro, posture: "iphone-18-pro" }]
  if (mode === "folded" || mode === "unfolded") return [{ device: duo, posture: state.duoPosture }]
  open ??= new Device("duo-open", "iPhone Duo · Unfolded")
  return [{ device: pro, posture: "iphone-18-pro" }, { device: duo, posture: "duo-closed" }, { device: open, posture: "duo-open" }]
}

function render(_previousMode?: Mode) {
  if (state.mode === "all" && state.duoPosture !== "duo-closed") {
    state.duoPosture = "duo-closed"
    duo.apply("duo-closed", false)
    duo.sync()
  }
  const visible = devicesFor(state.mode)
  const wanted = new Set(visible.map(entry => entry.device.root))
  // Never move a connected frame: re-parenting an iframe reloads it and loses the note's state.
  const order = [pro, duo, open]
  order.forEach((device, index) => {
    if (!device) return
    if (wanted.has(device.root)) {
      if (!device.root.isConnected) {
        const next = order.slice(index + 1).find(other => other?.root.isConnected)
        stage.insertBefore(device.root, next?.root ?? null)
      }
      device.root.hidden = false
    } else if (device.root.isConnected) {
      device.root.hidden = true // hidden frames stay alive, with their state
    }
  })
  root.dataset.mode = state.mode
  root.dataset.theme = state.theme
  document.documentElement.classList.toggle("dark", state.theme === "dark")
  document.documentElement.dataset.keyboard = String(state.keyboard)
  document.documentElement.dataset.hinge = String(state.hinge)
  document.documentElement.dataset.safe = String(state.safe)
  for (const button of root.querySelectorAll<HTMLButtonElement>(".st-seg-btn")) {
    const group = button.dataset.group
    button.setAttribute("aria-pressed", String(group === "mode" ? button.dataset.value === state.mode : button.dataset.value === state.theme))
  }
  for (const button of root.querySelectorAll<HTMLButtonElement>(".st-toggle")) {
    button.setAttribute("aria-pressed", String(state[button.dataset.toggle as "keyboard" | "hinge" | "safe"]))
  }
  const duoMode = state.mode === "folded" || state.mode === "unfolded"
  foldButton.toggleAttribute("disabled", !duoMode)
  foldButton.querySelector("span:last-child")!.textContent = state.duoPosture === "duo-open" ? "Fold" : "Unfold"
  const target = state.mode === "18pro" || state.mode === "all" ? "iphone-18-pro" : state.duoPosture
  fullscreen.setAttribute("href", appUrl(target))
  fit()
}

let folding = 0
function setDuoPosture(next: Posture, animate = true) {
  if (state.duoPosture === next) return
  state.duoPosture = next
  clearTimeout(folding)
  duo.apply(next, animate)
  root.dataset.folding = animate ? "true" : "false"
  fit()
  // Switch the app's posture halfway through the hinge motion so neither layout is seen stretched.
  folding = window.setTimeout(() => {
    duo.sync()
    folding = window.setTimeout(() => { root.dataset.folding = "false"; duo.root.removeAttribute("data-animate") }, FOLD_MS / 2)
  }, animate ? FOLD_MS / 2 : 0)
}

root.addEventListener("click", event => {
  const target = (event.target as HTMLElement).closest<HTMLElement>("button")
  if (!target) return
  if (target.dataset.group === "mode") {
    const previous = state.mode
    const next = target.dataset.value as Mode
    if (next === previous) return
    state.mode = next
    if (next === "folded" || next === "unfolded") {
      const posture: Posture = next === "unfolded" ? "duo-open" : "duo-closed"
      setDuoPosture(posture, previous === "folded" || previous === "unfolded")
    }
    render(previous)
    history.replaceState(null, "", `?device=${state.mode}&theme=${state.theme}`)
  } else if (target.dataset.group === "theme") {
    state.theme = target.dataset.value as "light" | "dark"
    for (const device of [pro, duo, open]) device?.post({ theme: state.theme })
    render()
    history.replaceState(null, "", `?device=${state.mode}&theme=${state.theme}`)
  } else if (target.dataset.toggle) {
    const key = target.dataset.toggle as "keyboard" | "hinge" | "safe"
    state[key] = !state[key]
    if (key === "keyboard") for (const device of [pro, duo, open]) device?.post({ keyboard: state.keyboard ? KEYBOARD_HEIGHT : 0 })
    render()
  } else if (target.dataset.action === "fold") {
    const next: Posture = state.duoPosture === "duo-open" ? "duo-closed" : "duo-open"
    state.mode = next === "duo-open" ? "unfolded" : "folded"
    setDuoPosture(next)
    render()
    history.replaceState(null, "", `?device=${state.mode}&theme=${state.theme}`)
  }
})

// The app's own keyboard dismiss button closes the simulated keyboard here too.
window.addEventListener("message", event => {
  if (event.origin !== location.origin) return
  if (event.data?.type === "one-mobile-preview:ready") {
    for (const device of [pro, duo, open]) if (device && device.frame.contentWindow === event.source) device.sync()
    return
  }
  if (event.data?.type === "one-mobile-preview:keyboard" && event.data.open === false && state.keyboard) {
    state.keyboard = false
    for (const device of [pro, duo, open]) device?.post({ keyboard: 0 })
    render()
  }
})
window.addEventListener("resize", fit)
render()
