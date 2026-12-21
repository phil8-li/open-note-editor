import assert from "node:assert/strict"
import test from "node:test"
import {
  DEVICE_GEOMETRY, applyPostureParams, detectDevicePosture, initialScrollMinimizeState, isDevicePosture,
  keyboardInsetFrom, nextScrollMinimizeState, parsePostureParams, writeKeyboardInset,
} from "../dist/mobile-posture.js"

const matcher = ({ width, height, coarse = false, segments = 1 }) => query => {
  // A tiny evaluator for the exact queries the detector asks.
  return query.split(" and ").every(part => {
    const [, feature, value] = part.match(/\(([\w-]+):\s*([\w.]+)\)/) ?? []
    const px = Number.parseFloat(value)
    switch (feature) {
      case "horizontal-viewport-segments": return segments === Number(value)
      case "min-width": return width >= px
      case "max-width": return width <= px
      case "min-height": return height >= px
      case "max-height": return height <= px
      case "pointer": return (value === "coarse") === coarse
      default: throw new Error(`unexpected query ${part}`)
    }
  })
}

test("posture detection follows the spec order and leaves desktop untouched", () => {
  assert.equal(detectDevicePosture({ matches: matcher({ width: 1440, height: 900 }) }), "desktop")
  assert.equal(detectDevicePosture({ matches: matcher({ width: 1024, height: 768, coarse: true }) }), "desktop")
  assert.equal(detectDevicePosture({ matches: matcher({ width: 402, height: 874, coarse: true }) }), "iphone-18-pro")
  assert.equal(detectDevicePosture({ matches: matcher({ width: 466, height: 678, coarse: true }) }), "duo-closed")
  assert.equal(detectDevicePosture({ matches: matcher({ width: 890, height: 626, coarse: true }) }), "duo-open")
  // A landscape iPhone keeps the phone posture: never the two-pane Duo layout, never desktop chrome.
  assert.equal(detectDevicePosture({ matches: matcher({ width: 874, height: 402, coarse: true }) }), "iphone-18-pro")
  assert.equal(detectDevicePosture({ matches: matcher({ width: 956, height: 440, coarse: true }) }), "iphone-18-pro")
  // The same small landscape window with a mouse is still desktop.
  assert.equal(detectDevicePosture({ matches: matcher({ width: 874, height: 402 }) }), "desktop")
  // A fine pointer at the unfolded size is a small desktop window, not a Duo.
  assert.equal(detectDevicePosture({ matches: matcher({ width: 890, height: 626 }) }), "desktop")
  // Dual viewport segments always mean unfolded, whatever the size.
  assert.equal(detectDevicePosture({ matches: matcher({ width: 1600, height: 900, segments: 2 }) }), "duo-open")
  // Explicit previews win over every media query; junk values are ignored.
  assert.equal(detectDevicePosture({ explicit: "duo-open", matches: matcher({ width: 402, height: 874 }) }), "duo-open")
  assert.equal(detectDevicePosture({ explicit: "desktop", matches: matcher({ width: 402, height: 874 }) }), "desktop")
  assert.equal(detectDevicePosture({ explicit: "watch", matches: matcher({ width: 402, height: 874 }) }), "iphone-18-pro")
  assert.equal(isDevicePosture("duo-closed"), true)
  assert.equal(isDevicePosture("tablet"), false)
})

test("device geometry keeps the Duo hinge exclusion zone centered", () => {
  const { width, hinge } = DEVICE_GEOMETRY["duo-open"]
  assert.equal(hinge.start + hinge.end, width)
  assert.equal(hinge.end - hinge.start, 16)
  assert.equal(DEVICE_GEOMETRY["iphone-18-pro"].height - DEVICE_GEOMETRY["duo-closed"].height, 196)
})

test("query parameters hydrate previews and are a no-op when absent", () => {
  assert.deepEqual(parsePostureParams(""), {})
  assert.deepEqual(parsePostureParams("?note=1&theme=sepia&posture=tablet&sat=-3&kbd=abc"), {})
  assert.deepEqual(parsePostureParams("?posture=duo-closed&theme=dark&sat=54&sab=24px&kbd=302"),
    { posture: "duo-closed", theme: "dark", safeTop: 54, safeBottom: 24, keyboard: 302 })

  const props = new Map()
  const classes = new Set()
  const root = {
    dataset: {},
    style: { setProperty: (name, value) => props.set(name, value), removeProperty: name => props.delete(name) },
    classList: { toggle: (token, force) => (force ? classes.add(token) : classes.delete(token)) },
  }
  applyPostureParams({}, root)
  assert.deepEqual(root.dataset, {})
  assert.equal(props.size, 0)

  applyPostureParams({ posture: "iphone-18-pro", theme: "dark", safeTop: 62, safeBottom: 34, keyboard: 302 }, root)
  assert.equal(root.dataset.devicePosture, "iphone-18-pro")
  assert.equal(root.dataset.postureSource, "explicit")
  assert.equal(root.dataset.virtualKeyboard, "open")
  assert.equal(root.dataset.keyboardSource, "explicit")
  assert.ok(classes.has("dark"))
  assert.equal(props.get("--mobile-safe-area-top"), "62px")
  assert.equal(props.get("--mobile-safe-area-bottom"), "34px")
  assert.equal(props.get("--mobile-keyboard-inset"), "302px")

  writeKeyboardInset(root, 0)
  assert.equal(root.dataset.virtualKeyboard, undefined)
  assert.equal(props.get("--mobile-keyboard-inset"), "0px")
  applyPostureParams({ posture: "desktop", theme: "light" }, root)
  assert.equal(root.dataset.devicePosture, undefined)
  assert.ok(!classes.has("dark"))
})

test("keyboard inset ignores toolbars and pinch zoom, reports real keyboards", () => {
  assert.equal(keyboardInsetFrom(874, null), 0)
  assert.equal(keyboardInsetFrom(874, { height: 874, offsetTop: 0 }), 0)
  assert.equal(keyboardInsetFrom(874, { height: 820, offsetTop: 0 }), 0, "a 54px toolbar is not a keyboard")
  assert.equal(keyboardInsetFrom(874, { height: 572, offsetTop: 0 }), 302)
  assert.equal(keyboardInsetFrom(874, { height: 572, offsetTop: 40 }), 262)
  assert.equal(keyboardInsetFrom(874, { height: 400, offsetTop: 0, scale: 2 }), 0, "pinch zoom is not a keyboard")
})

test("scroll minimize: down > 40px minimizes, up > 16px or the top expands, title pill at 36px", () => {
  let state = initialScrollMinimizeState()
  const scroll = (...tops) => { for (const top of tops) state = nextScrollMinimizeState(state, top) }
  scroll(20, 35)
  assert.equal(state.minimized, false)
  assert.equal(state.scrolled, false)
  scroll(36)
  assert.equal(state.scrolled, true, "compact title appears once the large title scrolls past 36px")
  assert.equal(state.minimized, false, "36px down is not enough to minimize")
  scroll(41)
  assert.equal(state.minimized, true)
  scroll(300, 600)
  assert.equal(state.minimized, true)
  scroll(590)
  assert.equal(state.minimized, true, "a 10px nudge up keeps the dock minimized")
  scroll(583)
  assert.equal(state.minimized, false, "17px up expands")
  scroll(600, 620)
  assert.equal(state.minimized, false, "37px further down from the turning point stays expanded")
  scroll(630)
  assert.equal(state.minimized, true)
  scroll(2)
  assert.equal(state.minimized, false, "reaching the top expands")
  assert.equal(state.scrolled, false)
})
