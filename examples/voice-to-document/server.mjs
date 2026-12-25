/**
 * The page and what stands behind it, on this machine only: a server that orders the edits of the note, and the voice
 * runtime. `npm start`, or `npm start -- --live meeting.wav` when the command `local-voice-live` is installed.
 */
import { spawnSync } from "node:child_process"
import http from "node:http"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { build } from "esbuild"
import { openNote } from "@phil8-li/open-note-editor/engine"
import { createNoteAuthority } from "@phil8-li/open-note-editor/sync"
import { createRecordings } from "./src/recordings.mjs"

const here = path => new URL(path, import.meta.url)
const START = [
  { id: "title", type: "heading", props: { level: 2 }, content: "Open day in the garden" },
  { id: "intro", type: "paragraph", content: "Notes from the meeting on Monday." },
  { id: "plan", type: "paragraph", content: "" },
  { id: "next", type: "heading", props: { level: 3 }, content: "Next steps" },
  { id: "mira", type: "bulletListItem", content: "Mira asks for the tables" },
  { id: "tomas", type: "bulletListItem", content: "Tomas prints the map" },
]

export async function start({ port = 4174, live = null, speed = 1 } = {}) {
  const page = await build({ entryPoints: [fileURLToPath(here("src/page.mjs"))], bundle: true, format: "esm", minify: true, write: false, logLevel: "error", conditions: ["browser"] })
  const files = {
    "/": ["text/html", await readFile(here("src/page.html"))],
    "/page.js": ["text/javascript", page.outputFiles[0].contents],
    "/page.css": ["text/css", await readFile(here("src/page.css"))],
    "/editor.css": ["text/css", await readFile(new URL(import.meta.resolve("@blocknote/core/style.css")))],
  }
  const recordings = createRecordings({ fixture: here("fixtures/recording.jsonl"), live, speed })
  const note = createNoteAuthority({ doc: openNote(START).doc }), noteId = crypto.randomUUID(), listeners = new Set()
  const tell = () => { for (const response of listeners) response.write(`${note.version}\n`) }

  const server = http.createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://localhost"), route = `${request.method} ${pathname}`
    const answer = (code, value) => response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(value))
    try {
      if (files[pathname] && request.method === "GET") return response.writeHead(200, { "content-type": `${files[pathname][0]}; charset=utf-8`, "cache-control": "no-store" }).end(files[pathname][1])
      // Only this page may write. A page of another site cannot send this header without a question that we do not answer.
      if (request.method === "POST" && request.headers["content-type"] !== "application/json") return answer(415, { message: "Send JSON." })
      let body = ""
      for await (const part of request) if ((body += part).length > 5_000_000) return answer(413, { code: "too-large", message: "The request is too large." })
      const value = body ? JSON.parse(body) : null, id = searchParams.get("id")
      if (route === "GET /note") return answer(200, { noteId, version: note.version, doc: note.doc.toJSON() })
      if (route === "GET /batches") return answer(200, await note.pull(Number(searchParams.get("since"))))
      if (route === "POST /batches") { const result = await note.push(value); answer(200, result); return tell() }
      if (route === "GET /news") { listeners.add(response); request.on("close", () => listeners.delete(response)); return response.writeHead(200, { "content-type": "text/plain" }).write(`${note.version}\n`) }
      if (route === "POST /recordings") { recordings.start(id); return answer(200, {}) }
      if (route === "POST /recordings/cancel") { recordings.cancel(id); return answer(200, {}) }
      if (route === "POST /recordings/acknowledge") { recordings.acknowledge(id, value.count); return answer(200, {}) }
      if (route === "GET /recordings/journal") { const lines = recordings.journal(id); return lines ? answer(200, lines) : answer(404, { message: "No such recording." }) }
      if (route === "GET /recordings/lines") {
        if (!recordings.journal(id)) return answer(404, { message: "No such recording." })
        response.writeHead(200, { "content-type": "application/x-ndjson" })
        for await (const line of recordings.follow(id)) { if (response.destroyed) return; response.write(line + "\n") }
        return response.end()
      }
      answer(404, { message: "Not found." })
    } catch (error) { if (!response.headersSent) answer(409, { code: error.code, message: error.message }) }
  })
  await new Promise((resolve, reject) => server.on("error", reject).listen(port, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}/`, note, recordings, close() { recordings.close(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) } }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { live: { type: "string" }, port: { type: "string", default: "4174" }, speed: { type: "string", default: "1" } } })
  let { live } = values
  if (live && spawnSync("local-voice-live", ["doctor"], { stdio: "ignore" }).error) {
    console.log("The command local-voice-live is not installed, so the recorded events are used. See the README of Open Local Voice Runtime.")
    live = null
  }
  const { url } = await start({ port: Number(values.port), live, speed: Number(values.speed) })
  console.log(`Open ${url}`)
}
