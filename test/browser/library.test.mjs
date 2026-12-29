import test from "node:test"
import { readFile } from "node:fs/promises"
import assert from "node:assert/strict"
import { openHost } from "./page.mjs"

const fixture = `
import "@phil8-li/open-design-system/css/palette.css"
import "@phil8-li/open-design-system/css/tokens.css"
import "@phil8-li/open-note-editor/library.css"
import { Folder, FolderRow, NoteCard, NoteLibrary } from "@phil8-li/open-note-editor/library"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
const root = createRoot(document.querySelector("#root"))
const host = window.host = { moves: [], errors: [], pause: ms => new Promise(resolve => setTimeout(resolve, ms)) }
addEventListener("error", e => host.errors.push(e.message))
addEventListener("unhandledrejection", e => host.errors.push(String(e.reason)))
const move = (...args) => { host.moves.push(args); return host.persist?.() }
host.render = (size, state, count = 3) => flushSync(() => root.render(
  <NoteLibrary onMoveNote={move}>
    <FolderRow>{Array.from({length: 5}, (_, i) => <Folder key={i} folderId={"folder" + i} name={"Reading notes from the coast " + i} size={size} count={count} state={state} onOpen={()=>{}} action={<button aria-label="Details">...</button>}/>)}</FolderRow>
    <section style={{display:"grid", gridTemplateColumns:"250px"}}><NoteCard noteId="travel" title="Itinerary" date="Monday" excerpt="Leave after breakfast" onOpen={()=>{}}/></section>
  </NoteLibrary>
))
host.render()
host.folder = document.querySelector('[data-slot="folder"]')
host.card = document.querySelector('[data-slot="note-card"]')
host.flight = () => document.querySelector('[data-slot="note-flight"]')
host.drag = type => {
  if (type === "dragstart") host.data = new DataTransfer()
  const target = type === "dragstart" || type === "dragend" ? host.card : host.folder
  target.dispatchEvent(new DragEvent(type, { bubbles:true, cancelable:true, dataTransfer:host.data }))
}
host.ready = true
`
const start = async t => {
  const page = await openHost('import "sample:library.tsx"', { "sample:library.tsx": fixture })
  t.after(() => page.close())
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true })
  return page
}
const near = (a, b, tolerance = .03) => assert.ok(Math.abs(a - b) < tolerance, `${a} vs ${b}`)

test("at 144 and 88 px Chrome draws the correct back, squircle, fan, lip, ink and hinge", async t => {
  const { run } = await start(t)
  for (const size of [144, 88]) for (const open of [false, true]) {
    const phone = size === 88, scale = phone ? 88 / 120 : 1
    const result = await run(async (size, open) => {
      host.render(size, open ? "open" : "closed")
      await host.pause(400)
      const art = host.folder.querySelector(".ods-folder-art"), frame = art.getBoundingClientRect()
      const svg = [...art.querySelectorAll("svg")].find(e => e.getBoundingClientRect().width)
      const flap = art.querySelector(".ods-folder-flap"), style = getComputedStyle(flap)
      const sheets = [...art.querySelectorAll(".ods-folder-stage:first-child i")].map(sheet => {
        const matrix = new DOMMatrix(getComputedStyle(sheet).transform)
        return [(matrix.e + sheet.offsetLeft) / 2, matrix.f / 2, Math.atan2(matrix.b, matrix.a) * 180 / Math.PI, +getComputedStyle(sheet, ":before").opacity]
      })
      return { width: frame.width, height: frame.height, back: svg.getAttribute("viewBox"), path: svg.firstChild.getAttribute("d"),
        shape: style.cornerTopLeftShape, radius: parseFloat(style.borderRadius)/2,
        angle: style.transform === "none" ? 0 : Math.asin(new DOMMatrix(style.transform).m23) * 180 / Math.PI,
        lip: flap.getBoundingClientRect().top - frame.top, sheets }
    }, size, open)
    near(result.width, size)
    near(result.height, (phone ? 94 : 112) * scale)
    assert.equal(result.back, phone ? "0 0 120 94" : "0 0 144 112")
    assert.ok(result.path.endsWith(phone ? "S117.5 26.22 117.5 37V76Z" : "S141.5 31.02 141.5 44V91Z"))
    if (result.shape) assert.ok(["squircle", "superellipse(2)"].includes(result.shape))
    near(result.radius, (phone ? 26 : 30) * (result.shape ? 1 : .5432))
    near(result.angle, open ? -33.75 : 0)
    near(result.lip, (open ? phone ? 37.199278 : 44.167696 : phone ? 27 : 32) * scale)
    const expected = phone ? open ? [[35,-3,13],[21,-13,-1],[5,-5,-10]] : [[28,17,1.5],[20,20,-1],[12,24,-1.5]]
      : open ? [[42,-4,13],[25,-16,-1],[6,-6,-10]] : [[34,20,1.5],[24,24,-1],[14,28,-1.5]]
    assert.equal(result.sheets.length, 3)
    for (const [i, sheet] of expected.entries()) [...sheet, +open].forEach((value, j) => near(result.sheets[i][j], value))
  }
})

test("a cancelled drag restores the original; release persists once, docks behind the pocket and receives", async t => {
  const { run } = await start(t)
  const result = await run(async () => {
    host.drag("dragstart"); host.drag("dragover"); await host.pause(30)
    const over = host.folder.dataset.state
    host.drag("dragend"); await host.pause(30)
    const cancelled = [host.folder.dataset.state, host.moves.length, !!host.flight()]
    host.drag("dragstart"); host.drag("dragover"); host.drag("drop"); host.drag("dragend")
    const atRelease = [host.moves.length, !!host.flight(), host.flight()?.inert]
    await host.pause(180)
    const dock = host.flight()?.closest(".ods-folder-stage")?.querySelector(".ods-folder-flap")
    const behind = !!(dock && (host.flight().compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING))
    await host.pause(190)
    const arrival = [host.folder.dataset.state, !!host.flight()]
    await host.pause(200)
    return { over, cancelled, atRelease, behind, arrival, end: host.folder.dataset.state, moves: host.moves, errors: host.errors }
  })
  assert.deepEqual(result, { over: "open", cancelled: ["closed", 0, false], atRelease: [1, true, true], behind: true, arrival: ["receiving", false], end: "closed", moves: [["travel", "folder0"]], errors: [] })
})

test("keyboard, menu and rejected moves share the drag lifecycle without hiding the source on failure", async t => {
  const { run, send } = await start(t)
  const key = key => send("Input.dispatchKeyEvent", { type: "keyDown", key, text: key === "Enter" ? "\r" : key, windowsVirtualKeyCode: key === "Enter" ? 13 : 77 })
  await run(() => { host.persist = () => Promise.reject(Error("offline")); host.card.querySelector("button").focus() })
  await key("m"); await key("Enter")
  await run(async () => { await host.pause(50) })
  assert.deepEqual(await run(() => [host.moves, !!host.flight(), host.folder.dataset.state, getComputedStyle(host.card).visibility, host.errors]), [[["travel", "folder0"]], false, "closed", "visible", []])
  await run(async () => { host.persist = () => false; host.card.querySelector(".one-card-move").click(); await host.pause(20); document.querySelector('[role="dialog"] button').click(); await host.pause(30) })
  assert.deepEqual(await run(() => [host.moves.length, !!host.flight(), host.folder.dataset.state, host.errors]), [2, false, "closed", []])
})

test("row responds to container width, and reduced motion replaces flight and glide with fixed poses", async t => {
  const { run, send } = await start(t)
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
  assert.deepEqual(await run(async () => {
    const track = host.folder.parentElement, root = document.querySelector("#root")
    root.style.maxWidth = "none"; root.style.width = "768px"
    const wide = [host.folder.offsetWidth, getComputedStyle(track).flexWrap]
    root.style.width = "320px"; root.dir = "rtl"
    const narrow = [host.folder.offsetWidth, getComputedStyle(track).flexWrap, track.scrollWidth > track.clientWidth]
    host.drag("dragstart"); host.drag("dragover"); await host.pause(30); host.drag("drop"); await host.pause(40)
    const result = [wide, narrow, !!host.flight(), host.folder.dataset.state, getComputedStyle(host.folder.querySelector("bdi")).whiteSpace, host.moves.length]
    await host.pause(200)
    return [...result, host.folder.dataset.state, host.errors]
  }), [[144, "wrap"], [88, "nowrap", true], false, "receiving", "normal", 1, "closed", []])
})

test("native mouse release in the example holds the destination until pointer exit", async t => {
  const example = await readFile(new URL("../../examples/library.tsx", import.meta.url), "utf8")
  const { run, send, close } = await openHost('import "sample:example.tsx"; requestAnimationFrame(() => window.host = { ready: true })', {
    "sample:example.tsx": example.replace("./library-demo.css", "./examples/library-demo.css"),
  })
  t.after(close)
  const [card, target] = await run(() => ['[data-slot="note-card"]', '[data-slot="folder"]'].map(selector => {
    const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect()
    return { x: x + width / 2, y: y + height / 2 }
  }))
  const mouse = (type, position, buttons) => send("Input.dispatchMouseEvent", { type, ...position, buttons, button: "left", clickCount: 1 })
  await mouse("mouseMoved", card, 0)
  await mouse("mousePressed", card, 1)
  await mouse("mouseMoved", { ...card, y: card.y - 45 }, 1)
  await mouse("mouseMoved", target, 1)
  await mouse("mouseMoved", target, 1)
  await mouse("mouseReleased", target, 0)
  assert.deepEqual(await run(async () => {
    await new Promise(done => setTimeout(done, 650))
    const folder = document.querySelector('[data-slot="folder"]')
    return [document.querySelectorAll('[data-slot="note-card"]').length, folder.hasAttribute("data-held"), +getComputedStyle(folder.querySelector("i"), ":before").opacity]
  }), [7, true, 1])
  await mouse("mouseMoved", card, 0)
  assert.equal(await run(async () => {
    await new Promise(done => setTimeout(done, 300))
    return +getComputedStyle(document.querySelector(".ods-folder-sheets i"), ":before").opacity
  }), 0)
})

test("a pinned menu bounds the caption glide, and forced colors preserve the drop outline", async t => {
  const { run, send } = await start(t)
  const [width, reserve, duration, delay, travel, overflow] = await run(async () => {
    host.render(144)
    host.folder.querySelector("button").focus()
    await host.pause(40)
    const title = host.folder.querySelector("bdi"), style = getComputedStyle(title)
    const name = getComputedStyle(host.folder.querySelector(".ods-folder-name"))
    return [host.folder.clientWidth, parseFloat(name.paddingInlineEnd), parseFloat(style.transitionDuration), parseFloat(style.transitionDelay), parseFloat(style.getPropertyValue("--travel")), title.offsetWidth - title.parentElement.clientWidth]
  })
  assert.equal(width, 144)
  near(reserve, 40)
  near(travel, overflow)
  near(duration, Math.min(7, Math.max(.8, overflow / 32)))
  near(delay, .3)
  await send("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] })
  assert.deepEqual(await run(() => {
    host.render(88, "open")
    const art = host.folder.querySelector(".ods-folder-art")
    return [getComputedStyle(art.querySelector("i"), ":before").display, getComputedStyle(art.querySelector(".ods-folder-flap")).boxShadow,
      getComputedStyle(art.querySelector(".ods-folder-flap"), ":after").borderTopWidth]
  }), ["none", "none", "4px"])
})

test("slow saves keep data-moving hidden until settlement without letting late failures disturb a newer move", async t => {
  const slowFixture = `
import "@phil8-li/open-design-system/css/palette.css"
import "@phil8-li/open-design-system/css/tokens.css"
import "@phil8-li/open-note-editor/library.css"
import { Folder, FolderRow, NoteCard, NoteLibrary, useMoveNote } from "@phil8-li/open-note-editor/library"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
const host = window.host = { pending: [], errors: [], pause: ms => new Promise(resolve => setTimeout(resolve, ms)) }
addEventListener("error", e => host.errors.push(e.message))
addEventListener("unhandledrejection", e => host.errors.push(String(e.reason)))
function Bridge() { host.move = useMoveNote(); return null }
const persist = () => new Promise((resolve, reject) => { host.pending.push({ resolve, reject }) })
flushSync(() => createRoot(document.querySelector("#root")).render(
  <NoteLibrary onMoveNote={persist}>
    <Bridge />
    <FolderRow>
      <Folder folderId="reading" name="Reading" count={1} motion={{ flight: 400 }} />
      <Folder folderId="travel" name="Travel" count={0} />
    </FolderRow>
    <section style={{ display: "grid", gridTemplateColumns: "250px 250px", gap: 16 }}>
      <NoteCard noteId="alpha" title="Alpha" excerpt="First note" date="Monday" />
      <NoteCard noteId="beta" title="Beta" excerpt="Second note" date="Tuesday" />
    </section>
  </NoteLibrary>
))
host.ready = true
`
  const page = await openHost('import "sample:slow.tsx"', { "sample:slow.tsx": slowFixture })
  t.after(page.close)
  const result = await page.run(async () => {
    const [alpha, beta] = document.querySelectorAll('[data-slot="note-card"]')
    const [reading, travel] = document.querySelectorAll('[data-slot="folder"]')
    const flight = () => document.querySelector('[data-slot="note-flight"]')
    const source = alpha.getBoundingClientRect()
    host.move("alpha", "reading")
    const copy0 = flight()
    const rect0 = copy0.getBoundingClientRect()
    const origin = getComputedStyle(copy0).transformOrigin.split(" ").map(parseFloat)
    let tilted = null
    for (let i = 0; i < 20 && !tilted; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      const copy = flight()
      if (!copy || copy.closest(".ods-folder-incoming")) break
      const matrix = new DOMMatrix(getComputedStyle(copy).transform)
      if (Math.abs(matrix.b) > 0.001) {
        const box = copy.getBoundingClientRect()
        tilted = {
          dx: box.left + box.width / 2 - (source.width / 2 + matrix.e),
          dy: box.top + box.height / 2 - (source.height / 2 + matrix.f),
        }
      }
    }
    // Wait past flight (400 ms) + receipt (150 ms) while persistence is still pending.
    await host.pause(620)
    const at620 = [reading.dataset.state, !!flight(), alpha.hasAttribute("data-moving"), getComputedStyle(alpha).visibility]
    host.pending[0].resolve(true)
    await host.pause(20)
    const afterResolve = [alpha.hasAttribute("data-moving"), getComputedStyle(alpha).visibility]

    // Start a slow move on alpha, then a newer move on beta; late rejection of alpha must only unhide alpha.
    host.move("alpha", "travel")
    await host.pause(520)
    host.move("beta", "reading")
    await host.pause(30)
    host.pending[1].reject(new Error("offline"))
    await host.pause(30)
    const isolated = [alpha.hasAttribute("data-moving"), beta.hasAttribute("data-moving"), reading.dataset.state, !!flight()]

    // Re-moving beta while its previous save is still pending keeps beta hidden when the stale promise settles.
    host.move("beta", "travel")
    const reusedCopyHidden = flight()?.hasAttribute("data-moving") ?? false
    host.pending[2].resolve(false)
    await host.pause(30)
    const sameCardOwned = [beta.hasAttribute("data-moving"), reusedCopyHidden, travel.dataset.state]
    host.pending[3].reject(new Error("offline"))
    await host.pause(30)
    const afterFinalReject = [beta.hasAttribute("data-moving"), travel.dataset.state, !!flight(), host.errors]
    return {
      startDelta: [rect0.left - source.left, rect0.top - source.top, rect0.width - source.width, rect0.height - source.height],
      originDelta: [origin[0] - source.width / 2, origin[1] - source.height / 2],
      tilted, at620, afterResolve, isolated, sameCardOwned, afterFinalReject,
    }
  })
  for (const delta of [...result.startDelta, ...result.originDelta]) near(delta, 0, 0.05)
  assert.ok(result.tilted, "expected a rotated mid-flight sample before docking")
  near(result.tilted.dx, 0, 0.05)
  near(result.tilted.dy, 0, 0.05)
  assert.deepEqual(result.at620, ["closed", false, true, "hidden"])
  assert.deepEqual(result.afterResolve, [false, "visible"])
  assert.deepEqual(result.isolated, [false, true, "open", true])
  assert.deepEqual(result.sameCardOwned, [true, false, "open"])
  assert.deepEqual(result.afterFinalReject, [false, "closed", false, []])
})
