/** The page in Chromium: the caret, the keyboard, a reload in the middle, and the names of the controls. */
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { executablePath, open } from "./browser.mjs"

const page = (name, options, run) => test(name, { skip: !executablePath && "No Chromium. Set CHROME_BIN." }, async () => {
  const app = await open(options)
  try { await run(app); assert.deepEqual(app.errors, []) } finally { await app.close() }
})
const button = (app, name) => app.page.getByRole("button", { name, exact: true })
const finished = app => app.page.locator("#listening", { hasText: "Dictation finished. 12 sentences." }).waitFor()
const settled = async app => { await app.page.locator("#state", { hasText: "Saved, and sent to your colleague." }).waitFor(); assert.equal(await app.text("mine"), await app.text("other")) }
const times = (text, part) => text.split(part).length - 1

describe("the page", { concurrency: 4 }, () => {
  page("a dictation goes to the caret, and the colleague sees it", { speed: 12 }, async app => {
    await app.mine.getByText("Tomas prints the map").click()
    await app.page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End")
    await button(app, "Start dictation").click()
    await app.page.locator(".preview .pending", { hasText: /\w/ }).first().waitFor()
    assert.doesNotMatch(await app.text("other"), /Let's/)
    await finished(app)
    await settled(app)
    assert.match(await app.text("mine"), /Tomas prints the map Let's plan the open day/)
    assert.match(await app.page.locator("#missing").innerText(), /0:23 to 0:26\. The microphone changed\./)
    assert.equal(await app.page.locator(".preview").count(), 0)
  })

  page("a reload in the middle, events in the wrong order, and no network lose nothing", { speed: 6 }, async app => {
    await app.page.getByLabel("Events come twice and in the wrong order").check()
    await app.page.getByLabel("Your device has no network").check()
    await button(app, "Start dictation").click()
    for (const words of ["We open the gate", "The seed swap"]) {
      await app.mine.getByText(words).waitFor()
      await button(app, "Reload the page now").click()
      await app.page.locator("body[data-ready]").waitFor()
    }
    await finished(app)
    await settled(app)
    const text = await app.text("mine")
    for (const words of ["Let's plan", "We open", "Mira brings", "The seed swap", "Please write", "So we have", "下午有一个", "我们需要", "请大家", "If it rains", "Tomas checks", "That is all"]) assert.equal(times(text, words), 1, words)
  })

  page("undo and redo with the keyboard take one sentence, and typing of both people stays", { speed: 12 }, async app => {
    await button(app, "Start dictation").click()
    await app.mine.getByText("Mira brings the tables").waitFor()
    await app.other.getByText("Notes from the meeting").click()
    await app.page.keyboard.type("[tea] ")
    await finished(app)
    await settled(app)
    await app.mine.getByText("If it rains").click()
    await app.page.keyboard.press("Meta+z")
    assert.doesNotMatch(await app.text("mine"), /That is all/)
    assert.match(await app.text("mine"), /Tomas checks the weather/)
    await app.page.keyboard.press("Meta+Shift+z")
    await settled(app)
    assert.equal(times(await app.text("mine"), "That is all for today."), 1)
    assert.match(await app.text("mine"), /\[tea\]/)
  })

  page("a full disk is said, and another try saves", { speed: 12 }, async app => {
    await button(app, "Start dictation").click()
    await app.mine.getByText("We open the gate").waitFor()
    await app.page.getByLabel("Your device cannot save").check()
    await app.page.locator("#state", { hasText: "This device cannot save your last changes." }).waitFor()
    assert.doesNotMatch(await app.text("other"), /Tomas checks/)
    await finished(app)
    assert.doesNotMatch(await app.text("other"), /Tomas checks/)
    await app.page.getByLabel("Your device cannot save").uncheck()
    await button(app, "Try again").click()
    await settled(app)
  })

  page("a cancel keeps the final sentences", { speed: 6 }, async app => {
    await button(app, "Start dictation").click()
    await app.page.locator(".preview", { hasText: "Mira" }).waitFor()
    await button(app, "Cancel dictation").click()
    await app.page.locator("#listening", { hasText: "Dictation cancelled. 2 sentences stayed." }).waitFor()
    await settled(app)
    assert.equal(await app.page.locator(".preview").count(), 0)
    assert.doesNotMatch(await app.text("mine"), /Mira brings/)
  })

  page("a preview has the space before the text behind it, and a request that is too large is said", { speed: 3 }, async app => {
    await app.page.route("**/batches", (route, request) => request.method() === "POST" ? route.fulfill({ status: 413, contentType: "application/json", body: JSON.stringify({ code: "too-large", message: "The request is too large." }) }) : route.continue())
    await app.mine.getByText("Tomas prints the map").click()
    await app.page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home")
    await button(app, "Start dictation").click()
    await app.page.locator(".preview .pending", { hasText: /\w/ }).first().waitFor()
    assert.match(await app.mine.getByText("Tomas prints the map").textContent(), /^\S.* Tomas prints the map$/)
    await app.page.locator("#state", { hasText: "Your changes are too large for the server. They stay on this device." }).waitFor()
    app.errors.splice(0) // The browser writes each 413 to the console.
  })

  for (const width of [390, 1440]) page(`text at 200 % at ${width} px`, { width, height: 844, speed: 12 }, async app => {
    await button(app, "Start dictation").click()
    await finished(app)
    const sizes = () => app.page.evaluate(() => Object.fromEntries(["h1", "h2", "#missing h3", "p", "button", "label", "#mine .bn-inline-content", "#mine [data-content-type=heading] .bn-inline-content"].map(name => [name, parseFloat(getComputedStyle(document.querySelector(name)).fontSize)])))
    const normal = await sizes()
    await app.page.evaluate(() => { document.documentElement.style.fontSize = "32px" })
    await app.page.waitForTimeout(400) // The headings of the editor change their size slowly.
    const large = await sizes()
    for (const [name, size] of Object.entries(normal)) assert.equal(large[name], 2 * size, name)
    const report = await app.page.evaluate(() => ({
      wide: document.documentElement.scrollWidth > innerWidth,
      tight: [...document.querySelectorAll("button")].filter(node => node.offsetParent).filter(node => { const text = document.createRange(); text.selectNodeContents(node); return node.getBoundingClientRect().height - text.getBoundingClientRect().height < 8 }).map(node => node.textContent),
    }))
    assert.deepEqual(report, { wide: false, tight: [] })
  })

  for (const dark of [false, true]) page(`names, contrast and width at 390 px, ${dark ? "dark" : "light"}`, { width: 390, height: 844, dark, speed: 12 }, async app => {
    await button(app, "Start dictation").click()
    await app.page.locator(".preview .pending", { hasText: /\w/ }).first().waitFor()
    const report = await app.page.evaluate(() => {
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })
      const rgb = (color, below = [0, 0, 0]) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = `rgb(${below})`; canvas.fillRect(0, 0, 1, 1); canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3) }
      const light = color => { const [r, g, b] = color.map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
      const behind = element => { const list = []; for (let at = element; at; at = at.parentElement) list.unshift(getComputedStyle(at).backgroundColor); return list.reduce((below, color) => rgb(color, below), [255, 255, 255]) }
      const low = []
      for (const element of document.querySelectorAll("h1, h2, h3, p, button:not([aria-disabled=true]), label, .stable, .pending, .bn-inline-content, li span")) {
        if (!element.textContent.trim() || !element.offsetParent) continue
        const below = behind(element), [a, b] = [light(rgb(getComputedStyle(element).color, below)), light(below)].sort((x, y) => y - x)
        if ((a + 0.05) / (b + 0.05) < 4.5) low.push(element.textContent.slice(0, 40))
      }
      return { low, wide: document.documentElement.scrollWidth > innerWidth, unnamed: [...document.querySelectorAll("button, input, [contenteditable=true]")].filter(node => !(node.textContent.trim() || node.ariaLabel || node.closest("label"))).length }
    })
    assert.deepEqual(report, { low: [], wide: false, unnamed: 0 })
    await finished(app)
  })
})
