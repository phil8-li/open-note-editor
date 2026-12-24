#!/usr/bin/env node
// Automated Playwright smoke test for cookieless marketing tracking (Open Note Editor).
// Usage: PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/track-smoke.mjs

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { startServer } from "./serve-site.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const SITE_DIR = path.join(ROOT, "site")
const BUILT_DIR = path.join(ROOT, ".site")

async function loadPlaywright() {
  const candidates = []
  if (process.env.PLAYWRIGHT_MODULE) candidates.push(path.resolve(process.env.PLAYWRIGHT_MODULE))
  if (process.env.SITE_PLAYWRIGHT_DIR) {
    const base = path.resolve(process.env.SITE_PLAYWRIGHT_DIR)
    candidates.push(path.join(base, "node_modules/playwright/index.mjs"), path.join(base, "playwright/index.mjs"))
  }
  for (const p of candidates) {
    if (fs.existsSync(p)) return import(pathToFileURL(p).href)
  }
  try {
    return await import("playwright")
  } catch {
    throw new Error("Playwright not found. Set PLAYWRIGHT_MODULE or SITE_PLAYWRIGHT_DIR.")
  }
}

function checkStatic() {
  const trackPath = path.join(SITE_DIR, "track.js")
  const trackSrc = fs.readFileSync(trackPath, "utf8")
  const trackBytes = Buffer.byteLength(trackSrc, "utf8")
  assert(trackBytes < 3072, `site/track.js is ${trackBytes} bytes (must be < 3072)`)
  assert(!/\b(document\.cookie|localStorage|sessionStorage)\b/.test(trackSrc), "track.js must not reference cookie/storage APIs")
  assert(/export\s+const\s+GOATCOUNTER_SITE_CODE\s*=\s*""/.test(trackSrc), "GOATCOUNTER_SITE_CODE must default to empty string")

  const ico = fs.readFileSync(path.join(SITE_DIR, "favicon.ico"))
  assert.equal(ico.readUInt16LE(0), 0, "favicon.ico reserved bytes")
  assert.equal(ico.readUInt16LE(2), 1, "favicon.ico type=1")
  assert.equal(ico.readUInt16LE(4), 3, "favicon.ico must contain 3 sizes (16/32/48)")

  assert(fs.existsSync(path.join(SITE_DIR, "llms-full.txt")), "site/llms-full.txt missing")
  assert(fs.readFileSync(path.join(SITE_DIR, "llms.txt"), "utf8").includes("llms-full.txt"), "llms.txt must link llms-full.txt")

  assert(fs.existsSync(path.join(BUILT_DIR, "track.js")), ".site/track.js missing (run build-site.mjs first)")
  assert(fs.existsSync(path.join(BUILT_DIR, "favicon.ico")), ".site/favicon.ico missing")
  assert(fs.existsSync(path.join(BUILT_DIR, "llms-full.txt")), ".site/llms-full.txt missing")
  assert(!fs.existsSync(path.join(BUILT_DIR, "track-smoke.mjs")), "track-smoke.mjs must not be staged")
  assert(!fs.existsSync(path.join(BUILT_DIR, "docs/growth-learnings.md")), "growth-learnings.md must not be staged")
  console.log(`PASS  static (track.js=${trackBytes}B, favicon.ico=${ico.length}B, staged clean)`)
}

async function main() {
  checkStatic()
  const { chromium } = await loadPlaywright()
  const srv = await startServer({ root: BUILT_DIR, port: 0, host: "127.0.0.1" })
  const browser = await chromium.launch({ headless: true })

  try {
    // 1. Default load (empty GOATCOUNTER_SITE_CODE) on / and /compare/
    for (const route of ["/", "/compare/"]) {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      const gcReqs = []
      const consoleErrs = []
      const pageErrs = []
      page.on("request", (req) => {
        if (/gc\.zgo\.at|goatcounter\.com/i.test(req.url())) gcReqs.push(req.url())
      })
      page.on("console", (msg) => { if (msg.type() === "error") consoleErrs.push(msg.text()) })
      page.on("pageerror", (err) => pageErrs.push(err.message))

      await page.goto(`${srv.url}${route.slice(1)}`, { waitUntil: "networkidle" })
      await page.waitForTimeout(300)
      assert.equal((await ctx.cookies()).length, 0, `${route}: expected 0 cookies`)
      assert.equal(await page.evaluate(() => window.localStorage.length), 0, `${route}: expected 0 localStorage keys`)
      assert.equal(gcReqs.length, 0, `${route}: unexpected GoatCounter requests: ${gcReqs.join(", ")}`)
      assert.equal(consoleErrs.length, 0, `${route}: console errors: ${consoleErrs.join("; ")}`)
      assert.equal(pageErrs.length, 0, `${route}: page errors: ${pageErrs.join("; ")}`)

      if (route === "/") {
        const timing = await page.evaluate(() => {
          const nav = performance.getEntriesByType("navigation")[0]
          const tr = performance.getEntriesByType("resource").find((e) => e.name.endsWith("/track.js"))
          const headScript = document.head.querySelector('script[src*="track.js"]')
          return { found: Boolean(tr), start: tr?.startTime ?? -1, dcl: nav?.domContentLoadedEventEnd ?? 0, headScript: Boolean(headScript) }
        })
        assert(timing.found && !timing.headScript && timing.start >= timing.dcl - 5, `track.js should load post-load: ${JSON.stringify(timing)}`)
      }
      await ctx.close()
      console.log(`PASS  default-load ${route} (0 cookies, 0 storage, 0 GC requests, 0 errors)`)
    }

    // 2. Instrumented load on / (UTM, clicks, non-home exclusions, demo once, scroll 50/90, engaged:30s)
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      const page = await ctx.newPage()
      await page.clock.install()
      await page.addInitScript(() => {
        window.__events = []
        window.goatcounter = { count(ev) { window.__events.push(ev) } }
      })
      const q = "?utm_source=x&utm_campaign=launch-smoke&utm_medium=social&utm_content=hero&fbclid=dropme"
      await page.goto(`${srv.url}${q}`, { waitUntil: "load" })
      await page.waitForFunction(() => window.__events.some((e) => e.path === "source:x"))

      const norm = await page.evaluate(() => window.goatcounter.path(location.pathname))
      assert.equal(norm, "/?utm_source=x&utm_medium=social&utm_campaign=launch-smoke&utm_content=hero")

      // Prevent navigation in bubble phase ONLY (track.js runs in capture phase and must never preventDefault).
      await page.evaluate(() => {
        window.__preventedByTrack = false
        document.addEventListener("click", (e) => {
          if (e.defaultPrevented) window.__preventedByTrack = true
          if (e.target.closest("a[href]")) e.preventDefault()
        })
      })

      await page.click("#hero-copy-install")
      await page.click('[data-cmd-mode="clone"]')
      await page.click('#cmd-headless-clone [data-copy]')
      await page.click("#tab-headless")
      await page.click(".hl-code-wrap [data-copy]")
      await page.click('a[href="https://github.com/phil8-li/open-note-editor"]')
      await page.click('a[href="./compare/"]')
      await page.click('a[href="./setup.md"]')
      await page.click('a[href="./demo/"]')
      await page.click('a[href="https://github.com/phil8-li/open-note-editor/issues"]')
      await page.click('a[href="https://github.com/phil8-li/open-note-editor/blob/main/CONTRIBUTING.md"]')

      // Synthetic links for release/download/hash edge cases
      await page.evaluate(() => {
        const box = document.createElement("div")
        box.id = "smoke-links"
        box.innerHTML = [
          '<a id="sm-dmg" href="https://github.com/phil8-li/open-note-editor/releases/download/v1/app.dmg">dmg</a>',
          '<a id="sm-zip" href="https://github.com/phil8-li/open-note-editor/releases/download/v1/app.zip">zip</a>',
          '<a id="sm-tgz" href="https://codeload.github.com/phil8-li/open-note-editor/tar.gz/abc.tar.gz">tgz</a>',
          '<a id="sm-rel" href="https://github.com/phil8-li/open-note-editor/releases">rel</a>',
          '<a id="sm-hash" href="https://github.com/phil8-li/open-note-editor#readme">hash</a>',
        ].join("")
        document.body.append(box)
      })
      for (const id of ["#sm-dmg", "#sm-zip", "#sm-tgz", "#sm-rel", "#sm-hash"]) await page.click(id)

      // Demo interaction (click twice -> must fire exactly once)
      await page.click("#tab-contract")
      await page.click("#tab-transitions")

      // Scroll 50% and 90%
      await page.evaluate(() => {
        const h = document.documentElement.scrollHeight
        window.scrollTo(0, Math.ceil(h * 0.55))
        window.dispatchEvent(new Event("scroll"))
        window.scrollTo(0, h)
        window.dispatchEvent(new Event("scroll"))
        window.scrollTo(0, h)
        window.dispatchEvent(new Event("scroll"))
      })

      // Engaged 30s via fake clock
      const before30 = await page.evaluate(() => window.__events.filter((e) => e.path === "engaged:30s").length)
      assert.equal(before30, 0, "engaged:30s must not fire immediately")
      await page.clock.fastForward(30500)

      const { events, prevented } = await page.evaluate(() => ({ events: window.__events, prevented: window.__preventedByTrack }))
      assert.equal(prevented, false, "track.js must never call preventDefault()")
      const count = (name) => events.filter((e) => e.path === name && e.event === true).length
      assert.equal(count("source:x"), 1)
      assert.equal(count("campaign:launch-smoke"), 1)
      assert.equal(count("copy:install-commands"), 1)
      assert.equal(count("copy:clone-commands"), 1)
      assert.equal(count("copy:snippet"), 1)
      assert.equal(count("click:github-repo"), 1, "issues/blob/#readme must NOT emit click:github-repo")
      assert.equal(count("click:releases"), 1)
      assert.equal(count("click:compare"), 1)
      assert.equal(count("click:docs"), 2)
      assert.equal(count("download:dmg"), 1)
      assert.equal(count("download:zip"), 1)
      assert.equal(count("download:tarball"), 1)
      assert.equal(count("demo:interaction"), 1, "demo:interaction must fire exactly once")
      assert.equal(count("scroll:50"), 1)
      assert.equal(count("scroll:90"), 1)
      assert.equal(count("engaged:30s"), 1)
      await ctx.close()
      console.log(`PASS  instrumented / (${events.length} events verified)`)
    }

    // 3. Instrumented load on /compare/
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      const page = await ctx.newPage()
      await page.addInitScript(() => {
        window.__events = []
        window.goatcounter = { count(ev) { window.__events.push(ev) } }
      })
      await page.goto(`${srv.url}compare/?utm_source=hn&utm_campaign=cmp-smoke&utm_medium=community&utm_content=row`, { waitUntil: "load" })
      await page.waitForFunction(() => window.__events.some((e) => e.path === "source:hn"))
      const norm = await page.evaluate(() => window.goatcounter.path(location.pathname))
      assert.equal(norm, "/compare/?utm_source=hn&utm_medium=community&utm_campaign=cmp-smoke&utm_content=row")
      await page.evaluate(() => {
        document.addEventListener("click", (e) => { if (e.target.closest("a[href]")) e.preventDefault() })
      })
      await page.click('a[href="https://github.com/phil8-li/open-note-editor"]')
      await page.click('a[href="../setup.md"]')
      const events = await page.evaluate(() => window.__events)
      assert.equal(events.filter((e) => e.path === "source:hn").length, 1)
      assert.equal(events.filter((e) => e.path === "campaign:cmp-smoke").length, 1)
      assert.equal(events.filter((e) => e.path === "click:github-repo").length, 1)
      assert.equal(events.filter((e) => e.path === "click:docs").length, 1)
      await ctx.close()
      console.log("PASS  instrumented /compare/ (UTM + click events verified)")
    }

    // 4. DNT respected (zero events, zero injection)
    {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "doNotTrack", { value: "1", configurable: true })
        window.__events = []
        window.goatcounter = { count(ev) { window.__events.push(ev) } }
      })
      await page.goto(`${srv.url}?utm_source=x&utm_campaign=dnt`, { waitUntil: "networkidle" })
      await page.waitForTimeout(300)
      await page.click("#hero-copy-install")
      const res = await page.evaluate(async () => {
        const m = await import("./track.js")
        const injected = m.injectGoatCounter("smoke-test")
        return { events: window.__events.length, injected, scripts: document.querySelectorAll("script[data-goatcounter]").length }
      })
      assert.deepEqual(res, { events: 0, injected: false, scripts: 0 })
      await ctx.close()
      console.log("PASS  DNT respected (0 events, 0 scripts)")
    }

    // 5. Single guarded script injection + offline/blocked GoatCounter resilience
    {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      const pageErrs = []
      const jsConsoleErrs = []
      await page.route("https://gc.zgo.at/**", (r) => r.abort())
      page.on("pageerror", (err) => pageErrs.push(err.message))
      page.on("console", (msg) => {
        if (msg.type() === "error" && !/Failed to load resource|ERR_FAILED/i.test(msg.text())) {
          jsConsoleErrs.push(msg.text())
        }
      })
      await page.goto(srv.url, { waitUntil: "networkidle" })
      const res = await page.evaluate(async () => {
        const m = await import("./track.js")
        const bad = m.injectGoatCounter("../bad")
        const first = m.injectGoatCounter("smoke-test")
        const second = m.injectGoatCounter("smoke-test")
        const scripts = [...document.querySelectorAll("script[data-goatcounter]")]
        return {
          bad, first, second, count: scripts.length,
          src: scripts[0]?.getAttribute("src"),
          defer: scripts[0]?.defer,
          gc: scripts[0]?.dataset.goatcounter,
        }
      })
      await page.waitForTimeout(300)
      assert.deepEqual(res, {
        bad: false, first: true, second: false, count: 1,
        src: "https://gc.zgo.at/count.js", defer: true,
        gc: "https://smoke-test.goatcounter.com/count",
      })
      assert.equal(pageErrs.length, 0, `page errors: ${pageErrs.join("; ")}`)
      assert.equal(jsConsoleErrs.length, 0, `console errors: ${jsConsoleErrs.join("; ")}`)
      await ctx.close()
      console.log("PASS  script-injection & offline-resilience (1 guarded script, 0 JS errors)")
    }

    console.log("\nTRACK-SMOKE: PASS")
  } finally {
    await browser.close()
    await srv.close()
  }
}

await main()
