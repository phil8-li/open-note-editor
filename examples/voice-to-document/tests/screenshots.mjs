/** Pictures of the interesting states: `node tests/screenshots.mjs <folder>`. */
import { mkdirSync } from "node:fs"
import { applyNoteOperations } from "@phil8-li/open-note-editor/engine"
import { createNoteSync, noteSyncPlugin } from "@phil8-li/open-note-editor/sync"
import { EditorState } from "@tiptap/pm/state"
import { open } from "./browser.mjs"
import { blocksOf, headless } from "./world.mjs"

const folder = process.argv[2] ?? "screenshots"
mkdirSync(folder, { recursive: true })
for (const width of [390, 1440]) for (const dark of [false, true]) {
  const app = await open({ width, height: width === 390 ? 844 : 960, dark, speed: 6 }), { page } = app
  const shot = name => page.screenshot({ path: `${folder}/${width}-${dark ? "dark" : "light"}-${name}.png`, fullPage: true })
  // A preview is there for a part of a second, so look at each frame.
  const preview = pattern => page.waitForFunction(pattern => new RegExp(pattern).test(document.querySelector(".preview .pending")?.textContent ?? ""), pattern)
  const button = name => page.getByRole("button", { name, exact: true })
  await shot("1-start")
  await button("Start dictation").click()
  await preview("people|door")
  await shot("2-listening")
  // This device loses the network, and then someone deletes the line that the speech goes to.
  await app.other.getByText("The seed swap").waitFor()
  await page.getByLabel("Your device has no network").check()
  await app.mine.getByText("So we have water").waitFor()
  const view = headless([noteSyncPlugin({ clientId: "third", version: app.server.note.version })])
  view.updateState(EditorState.create({ doc: app.server.note.doc, plugins: view.state.plugins }))
  const sync = createNoteSync({ view, transport: app.server.note }), line = blocksOf(view.state.doc).find(({ text }) => text.startsWith("The seed swap"))
  view.dispatch(applyNoteOperations(view.state, [{ type: "remove", ids: [line.id] }]).transaction)
  await sync.flush()
  await sync.close()
  await preview("[\u4e00-\u9fff]")
  await shot("3-no-network")
  await page.getByLabel("Your device cannot save").check()
  await page.locator("#state", { hasText: "cannot save" }).waitFor()
  await shot("4-cannot-save")
  await page.getByLabel("Your device cannot save").uncheck()
  // The next sentence saves too, and then the button goes away.
  await button("Try again").click({ timeout: 1_000 }).catch(() => {})
  await app.mine.getByText("Tomas checks").waitFor()
  await page.getByLabel("Your device has no network").uncheck()
  await page.locator("#listening", { hasText: "Dictation finished" }).waitFor()
  await page.locator("#state", { hasText: "Saved, and sent" }).waitFor()
  await shot("5-finished")
  await page.evaluate(() => { document.documentElement.style.fontSize = "32px" })
  await page.waitForTimeout(400)
  await shot("6-text-at-200-percent")
  console.log(width, dark ? "dark" : "light", app.errors, (await app.text("mine")).replaceAll(/\n+/g, " / ").slice(0, 1200))
  await app.close()
}
