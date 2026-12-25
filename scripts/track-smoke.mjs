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
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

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

function verifyFaviconIco(icoPath) {
  const ico = fs.readFileSync(icoPath)
  assert.equal(ico.readUInt16LE(0), 0, "favicon.ico reserved bytes")
  assert.equal(ico.readUInt16LE(2), 1, "favicon.ico type=1")
  const count = ico.readUInt16LE(4)
  assert.equal(count, 3, "favicon.ico must contain 3 sizes (16/32/48)")
  const sizes = []
  for (let i = 0; i < count; i++) {
    const base = 6 + i * 16
    const w = ico.readUInt8(base) || 256
    const h = ico.readUInt8(base + 1) || 256
    const len = ico.readUInt32LE(base + 8)
    const off = ico.readUInt32LE(base + 12)
    assert.equal(w, h, `favicon.ico frame ${i} non-square: ${w}x${h}`)
    assert(off + len <= ico.length, `favicon.ico frame ${i} out of bounds`)
    assert(ico.subarray(off, off + 8).equals(PNG_MAGIC), `favicon.ico frame ${i} (${w}x${h}) is not PNG`)
    sizes.push(w)
  }
  assert.deepEqual(sizes.sort((a, b) => a - b), [16, 32, 48], `expected [16,32,48], got ${sizes}`)
  return ico.length
}

function checkStatic() {
  const trackSrc = fs.readFileSync(path.join(SITE_DIR, "track.js"), "utf8")
  const trackBytes = Buffer.byteLength(trackSrc, "utf8")
  assert(trackBytes < 2900, `site/track.js is ${trackBytes} bytes (must be < 2900)`)
  assert(!/\b(document\.cookie|localStorage|sessionStorage)\b/.test(trackSrc), "track.js must not reference cookie/storage APIs")
  const codeMatch = trackSrc.match(/export\s+const\s+GOATCOUNTER_SITE_CODE\s*=\s*"([^"]*)"/)
  assert(codeMatch, "GOATCOUNTER_SITE_CODE export missing")
  const configuredCode = codeMatch[1]

  const icoBytes = verifyFaviconIco(path.join(SITE_DIR, "favicon.ico"))
  assert(fs.existsSync(path.join(SITE_DIR, "llms-full.txt")), "site/llms-full.txt missing")
  assert(fs.readFileSync(path.join(SITE_DIR, "llms.txt"), "utf8").includes("llms-full.txt"), "llms.txt must link llms-full.txt")

  assert(fs.existsSync(path.join(BUILT_DIR, "track.js")), ".site/track.js missing (run build-site.mjs first)")
  assert(fs.existsSync(path.join(BUILT_DIR, "favicon.ico")), ".site/favicon.ico missing")
  assert(fs.existsSync(path.join(BUILT_DIR, "llms-full.txt")), ".site/llms-full.txt missing")
  assert(!fs.existsSync(path.join(BUILT_DIR, "track-smoke.mjs")), "track-smoke.mjs must not be staged")
  assert(!fs.existsSync(path.join(BUILT_DIR, "docs/growth-learnings.md")), "growth-learnings.md must not be staged")
  console.log(`PASS  static (track.js=${trackBytes}B, favicon.ico=${icoBytes}B [16/32/48 PNG], code="${configuredCode}")`)
  return configuredCode
}

async function main() {
  const configuredCode = checkStatic()
  const { chromium } = await loadPlaywright()
  const srv = await startServer({ root: BUILT_DIR, port: 0, host: "127.0.0.1" })
  const browser = await chromium.launch({ headless: true })

  try {
    // 1. Default load on / and /compare/
    for (const route of ["/", "/compare/"]) {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      if (configuredCode) await page.route("https://gc.zgo.at/**", (r) => r.fulfill({ status: 204, body: "" }))
      const gcReqs = []
      const consoleErrs = []
      const pageErrs = []
      page.on("request", (req) => { if (/gc\.zgo\.at|goatcounter\.com/i.test(req.url())) gcReqs.push(req.url()) })
      page.on("console", (msg) => { if (msg.type() === "error") consoleErrs.push(msg.text()) })
      page.on("pageerror", (err) => pageErrs.push(err.message))

      await page.goto(`${srv.url}${route.slice(1)}`, { waitUntil: "networkidle" })
      await page.waitForTimeout(300)
      assert.equal((await ctx.cookies()).length, 0, `${route}: expected 0 cookies`)
      assert.equal(await page.evaluate(() => window.localStorage.length), 0, `${route}: expected 0 localStorage keys`)
      assert.equal(consoleErrs.length, 0, `${route}: console errors: ${consoleErrs.join("; ")}`)
      assert.equal(pageErrs.length, 0, `${route}: page errors: ${pageErrs.join("; ")}`)

      if (!configuredCode) {
        assert.equal(gcReqs.length, 0, `${route}: unexpected GoatCounter requests: ${gcReqs.join(", ")}`)
        const gcGlobal = await page.evaluate(() => typeof window.goatcounter)
        assert.equal(gcGlobal, "undefined", `${route}: window.goatcounter must not be created when site code is empty`)
      }

      const timing = await page.evaluate(() => {
        const nav = performance.getEntriesByType("navigation")[0]
        const tr = performance.getEntriesByType("resource").find((e) => e.name.endsWith("/track.js"))
        const headScript = document.head.querySelector('script[src*="track.js"]')
        const bodyStatic = document.querySelector('script[src*="track.js"]')
        return { found: Boolean(tr), start: tr?.startTime ?? -1, dcl: nav?.domContentLoadedEventEnd ?? 0, headScript: Boolean(headScript), bodyStatic: Boolean(bodyStatic) }
      })
      assert(timing.found && !timing.headScript && !timing.bodyStatic && timing.start >= timing.dcl - 5, `${route}: track.js must load post-load dynamically: ${JSON.stringify(timing)}`)
      await ctx.close()
      console.log(`PASS  default-load ${route} (0 cookies, 0 storage, 0 errors, post-load dynamic import)`)
    }

    // 1b. Strict no-op when GOATCOUNTER_SITE_CODE === "" even if mock window.goatcounter exists
    if (!configuredCode) {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      await page.addInitScript(() => {
        window.__events = []
        window.goatcounter = { count(ev) { window.__events.push(ev) } }
      })
      await page.goto(`${srv.url}?utm_source=x&utm_campaign=noop`, { waitUntil: "networkidle" })
      await page.waitForTimeout(300)
      await page.click("#hero-copy-install")
      const noop = await page.evaluate(() => ({ events: window.__events.length, pathType: typeof window.goatcounter.path }))
      assert.deepEqual(noop, { events: 0, pathType: "undefined" }, "empty site code must be a strict no-op")
      await ctx.close()
      console.log("PASS  strict-noop (0 events, window.goatcounter untouched when site code empty)")
    }

    // 2. Instrumented active-mode load on /
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      const page = await ctx.newPage()
      await page.route("https://gc.zgo.at/**", (r) => r.fulfill({ status: 204, body: "" }))
      await page.clock.install()
      await page.addInitScript(() => {
        window.__events = []
        window.goatcounter = { count(ev) { window.__events.push(ev) } }
      })
      const q = "?utm_source=x&utm_campaign=one-launch-v1&utm_medium=social&utm_content=hero&fbclid=dropme"
      await page.goto(`${srv.url}${q}`, { waitUntil: "load" })
      await page.evaluate(async () => {
        const m = await import("./track.js")
        m.initTracking({ siteCode: "smoke-test", engageMs: 30000 })
      })
      await page.waitForFunction(() => window.__events.some((e) => e.path === "source:x"))

      const norm = await page.evaluate(() => window.goatcounter.path(location.pathname))
      assert.equal(norm, "/?utm_source=x&utm_medium=social&utm_campaign=one-launch-v1&utm_content=hero")

      await page.evaluate(() => {
        window.__preventedByTrack = false
        document.addEventListener("click", (e) => {
          if (e.defaultPrevented) window.__preventedByTrack = true
          if (e.target.closest("a[href]")) e.preventDefault()
        })
      })

      // Click install button twice rapidly to prove immunity to aria-label mutation
      await page.click("#hero-copy-install")
      await page.click("#cmd-headless-install [data-copy]")
      await page.click("#cmd-headless-install [data-copy]")
      await page.click('[data-cmd-mode="clone"]')
      await page.click("#cmd-headless-clone [data-copy]")
      await page.click("#cmd-headless-clone [data-copy]")
      await page.click("#tab-headless")
      await page.click(".hl-code-wrap [data-copy]")
      await page.click('a[href="https://github.com/phil8-li/open-note-editor"]')
      await page.click('a[href="./compare/"]')
      await page.click('a[href="./setup.md"]')
      await page.click('a[href="./demo/"]')
      await page.click('a[href="https://github.com/phil8-li/open-note-editor/issues"]')
      await page.click('a[href="https://github.com/phil8-li/open-note-editor/blob/main/CONTRIBUTING.md"]')

      await page.evaluate(() => {
        const box = document.createElement("div")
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

      // Demo interaction twice -> must fire once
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

      assert.equal(await page.evaluate(() => window.__events.filter((e) => e.path === "engaged:30s").length), 0)
      await page.clock.fastForward(30500)

      const { events, prevented } = await page.evaluate(() => ({ events: window.__events, prevented: window.__preventedByTrack }))
      assert.equal(prevented, false, "track.js must never call preventDefault()")
      const count = (name) => events.filter((e) => e.path === name && e.event === true).length
      assert.equal(count("source:x"), 1)
      assert.equal(count("campaign:one-launch-v1"), 1)
      assert.equal(count("copy:install-commands"), 3)
      assert.equal(count("copy:clone-commands"), 2)
      assert.equal(count("copy:snippet"), 1)
      assert.equal(count("click:github-repo"), 1)
      assert.equal(count("click:releases"), 1)
      assert.equal(count("click:compare"), 1)
      assert.equal(count("click:docs"), 2)
      assert.equal(count("download:dmg"), 1)
      assert.equal(count("download:zip"), 1)
      assert.equal(count("download:tarball"), 1)
      assert.equal(count("demo:interaction"), 1)
      assert.equal(count("scroll:50"), 1)
      assert.equal(count("scroll:90"), 1)
      assert.equal(count("engaged:30s"), 1)
      await ctx.close()
      console.log(`PASS  instrumented / (${events.length} events verified, incl. double-click copy stability)`)
    }

    // 3. Instrumented /compare/ (UTM + skip-link non-false-positive + same-host internal referrer)
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      const page = await ctx.newPage()
      await page.route("https://gc.zgo.at/**", (r) => r.fulfill({ status: 204, body: "" }))
      await page.addInitScript(() => {
        window.__events = []
        window.goatcounter = { count(ev) { window.__events.push(ev) } }
      })
      await page.goto(`${srv.url}compare/?utm_source=hn&utm_campaign=one-launch-v1&utm_medium=community&utm_content=row`, { waitUntil: "load" })
      await page.evaluate(async () => {
        const m = await import("../track.js")
        m.initTracking({ siteCode: "smoke-test" })
      })
      await page.waitForFunction(() => window.__events.some((e) => e.path === "source:hn"))
      const norm = await page.evaluate(() => window.goatcounter.path(location.pathname))
      assert.equal(norm, "/compare/?utm_source=hn&utm_medium=community&utm_campaign=one-launch-v1&utm_content=row")
      await page.evaluate(() => {
        document.addEventListener("click", (e) => { if (e.target.closest("a[href]")) e.preventDefault() })
      })
      await page.evaluate(() => document.querySelector('a.skip-link[href="#main"]').click())
      await page.click('a[href="https://github.com/phil8-li/open-note-editor"]')
      await page.click('a[href="../setup.md"]')
      const events = await page.evaluate(() => window.__events)
      assert.equal(events.filter((e) => e.path === "source:hn").length, 1)
      assert.equal(events.filter((e) => e.path === "campaign:one-launch-v1").length, 1)
      assert.equal(events.filter((e) => e.path === "click:compare").length, 0, "skip link on /compare/ must not emit click:compare")
      assert.equal(events.filter((e) => e.path === "click:github-repo").length, 1)
      assert.equal(events.filter((e) => e.path === "click:docs").length, 1)

      // Same-host internal navigation / -> /compare/ must NOT inflate source:direct
      await page.goto(srv.url, { waitUntil: "load" })
      await Promise.all([page.waitForURL("**/compare/"), page.click('a[href="./compare/"]')])
      await page.evaluate(async () => {
        window.__events = []
        const m = await import("../track.js")
        m.initTracking({ siteCode: "smoke-test" })
      })
      const internalSources = await page.evaluate(() => ({
        ref: document.referrer,
        sources: window.__events.filter((e) => e.path.startsWith("source:")),
      }))
      assert(internalSources.ref.startsWith(srv.url), `expected same-host referrer, got ${internalSources.ref}`)
      assert.equal(internalSources.sources.length, 0, `internal nav must not emit source:*, got ${JSON.stringify(internalSources.sources)}`)
      await ctx.close()
      console.log("PASS  instrumented /compare/ (UTM, skip-link clean, internal nav skips source:direct)")
    }

    // 4. DNT & GPC respected (zero events, zero globals, zero injection)
    for (const [label, prop, val] of [["DNT", "doNotTrack", "1"], ["GPC", "globalPrivacyControl", true]]) {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      await page.addInitScript(({ prop, val }) => {
        Object.defineProperty(navigator, prop, { value: val, configurable: true })
        window.__events = []
        window.goatcounter = { count(ev) { window.__events.push(ev) } }
      }, { prop, val })
      await page.goto(`${srv.url}?utm_source=x&utm_campaign=privacy`, { waitUntil: "load" })
      const res = await page.evaluate(async () => {
        const m = await import("./track.js")
        const initOk = m.initTracking({ siteCode: "smoke-test" })
        const injOk = m.injectGoatCounter("smoke-test")
        return {
          initOk, injOk,
          events: window.__events.length,
          pathType: typeof window.goatcounter.path,
          scripts: document.querySelectorAll("script[data-goatcounter]").length,
        }
      })
      assert.deepEqual(res, { initOk: false, injOk: false, events: 0, pathType: "undefined", scripts: 0 }, `${label} failed: ${JSON.stringify(res)}`)
      await ctx.close()
      console.log(`PASS  ${label} respected (0 events, 0 scripts, globals untouched)`)
    }

    // 5. Single guarded script injection + offline/blocked error recovery & retry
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
        const empty = m.injectGoatCounter("")
        const bad = m.injectGoatCounter("../bad")
        const first = m.injectGoatCounter("smoke-test")
        const second = m.injectGoatCounter("smoke-test")
        const scripts = [...document.querySelectorAll("script[data-goatcounter]")]
        return {
          empty, bad, first, second, count: scripts.length,
          src: scripts[0]?.getAttribute("src"),
          defer: scripts[0]?.defer,
          gc: scripts[0]?.dataset.goatcounter,
        }
      })
      assert.deepEqual(res, {
        empty: false, bad: false, first: true, second: false, count: 1,
        src: "https://gc.zgo.at/count.js", defer: true,
        gc: "https://smoke-test.goatcounter.com/count",
      })
      // Wait for abort -> onerror cleans up dead tag and allows clean retry
      await page.waitForFunction(() => document.querySelectorAll("script[data-goatcounter]").length === 0)
      const retryOk = await page.evaluate(async () => (await import("./track.js")).injectGoatCounter("smoke-test"))
      assert.equal(retryOk, true, "injectGoatCounter should allow retry after failed load cleanup")
      await page.waitForFunction(() => document.querySelectorAll("script[data-goatcounter]").length === 0)
      assert.equal(pageErrs.length, 0, `page errors: ${pageErrs.join("; ")}`)
      assert.equal(jsConsoleErrs.length, 0, `console errors: ${jsConsoleErrs.join("; ")}`)
      await ctx.close()
      console.log("PASS  script-injection & offline-error-recovery (1 guarded script, cleanup + retry, 0 JS errors)")
    }

    console.log("\nTRACK-SMOKE: PASS")
  } finally {
    await browser.close()
    await srv.close()
  }
}

await main()
