/** Chromium on this machine: `CHROME_BIN`, else the headless one of Playwright, else Chrome of a CI machine. */
import { existsSync, globSync } from "node:fs"
import { homedir } from "node:os"
import { chromium } from "playwright-core"
import { start } from "../server.mjs"

export const executablePath = process.env.CHROME_BIN ?? globSync(`${homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1243/*/chrome-headless-shell`)[0]
  ?? ["/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(path => existsSync(path))

export async function open({ width = 1440, height = 1000, dark = false, speed = 8 } = {}) {
  const server = await start({ port: 0, speed }), browser = await chromium.launch({ executablePath })
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", deviceScaleFactor: width < 600 ? 2 : 1 }), page = await context.newPage(), errors = []
  page.on("pageerror", error => errors.push(error.message))
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()) })
  await page.goto(server.url)
  await page.locator("body[data-ready]").waitFor()
  const text = id => page.locator(`#${id}`).innerText()
  return { server, page, errors, text, mine: page.locator("#mine"), other: page.locator("#other"), async close() { await browser.close(); await server.close() } }
}
