/**
 * The side of the voice runtime. It plays recording.jsonl at the speed of the speech, or runs `local-voice-live stream`
 * on a WAV file. It keeps the lines that the runtime stores in its journal, until the note has all of them.
 */
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"

const stored = line => /"isFinal":true|"type":"(gap|end)"/.test(line)

export function createRecordings({ fixture, live = null, speed = 1 }) {
  const lines = readFileSync(fixture, "utf8").trim().split("\n"), recordings = new Map()

  function add(recording, line) {
    if (recording.ended) return
    recording.lines.push(line)
    recording.ended = line.includes('"type":"end"')
    for (const wake of recording.waiting.splice(0)) wake()
  }

  /** The audio position of a line says when the runtime wrote it. */
  function play(id, recording) {
    const began = performance.now()
    let next = 0
    const step = () => {
      for (; next < lines.length && !recording.ended; next++) {
        const event = JSON.parse(lines[next]), due = event.type === "input" ? event.endSample / 16 / speed : 0
        const wait = due - (performance.now() - began)
        if (wait > 1) { recording.stop = clearTimeout.bind(null, setTimeout(step, wait)); return }
        add(recording, JSON.stringify({ ...event, recordingId: id }))
      }
    }
    step()
  }

  function listen(id, recording) {
    const { rate, channels, format, pcm } = readWav(live), bytes = rate * channels * (Number(format.slice(1)) / 8) / 10
    const child = spawn("local-voice-live", ["stream", "--recording-id", id, "--rate", String(rate), "--channels", String(channels), "--sample-format", format], { stdio: ["pipe", "pipe", "inherit"] })
    let rest = "", at = 0
    const feed = setInterval(() => { if (at >= pcm.length) { clearInterval(feed); child.stdin.end() } else child.stdin.write(pcm.subarray(at, at += bytes)) }, 100 / speed)
    child.stdout.setEncoding("utf8").on("data", text => { const parts = (rest + text).split("\n"); rest = parts.pop(); for (const line of parts) add(recording, line) })
    const fail = () => { clearInterval(feed); end(id, recording, "failed") }
    child.on("error", fail).on("close", fail).stdin.on("error", () => {})
    recording.stop = () => { clearInterval(feed); child.kill() }
  }

  function end(id, recording, state) {
    if (recording.ended) return
    const kept = recording.lines.filter(stored).map(line => JSON.parse(line))
    add(recording, JSON.stringify({ type: "end", recordingId: id, state, endSample: kept.at(-1)?.endSample ?? 0, segments: kept.length, gaps: kept.filter(({ type }) => type === "gap").length }))
  }

  return {
    start(id) {
      if (recordings.has(id)) return
      const recording = { lines: [], waiting: [], ended: false, stop() {}, acknowledged: 0 }
      recordings.set(id, recording)
      if (live) listen(id, recording)
      else play(id, recording)
    },
    /** Every line from the start, then each new one. */
    async* follow(id) {
      const recording = recordings.get(id)
      for (let at = 0; recording && (at < recording.lines.length || !recording.ended); at++) {
        while (at >= recording.lines.length && !recording.ended) await new Promise(resolve => recording.waiting.push(resolve))
        if (at >= recording.lines.length) return
        yield recording.lines[at]
      }
    },
    journal: id => recordings.get(id)?.lines.filter(stored) ?? null,
    cancel(id) { const recording = recordings.get(id); recording?.stop(); if (recording) end(id, recording, "cancelled") },
    acknowledge(id, count) { const recording = recordings.get(id); if (recording) recording.acknowledged = Math.max(recording.acknowledged, count) },
    /** Stop, and end each open answer of `follow`. */
    close() { for (const recording of recordings.values()) { recording.ended = true; recording.stop(); for (const wake of recording.waiting.splice(0)) wake() } },
  }
}

/** The audio of a WAV file with whole numbers or floats. */
function readWav(path) {
  const file = readFileSync(path)
  if (file.toString("latin1", 0, 4) !== "RIFF" || file.toString("latin1", 8, 12) !== "WAVE") throw new Error(`${path} is no WAV file.`)
  let head = null
  for (let at = 12; at + 8 <= file.length;) {
    const name = file.toString("latin1", at, at + 4), size = file.readUInt32LE(at + 4), body = at + 8
    if (name === "fmt ") head = { float: file.readUInt16LE(body) === 3, channels: file.readUInt16LE(body + 2), rate: file.readUInt32LE(body + 4), bits: file.readUInt16LE(body + 14) }
    if (name === "data" && head) return { rate: head.rate, channels: head.channels, format: `${head.float ? "f" : "s"}${head.bits}`, pcm: file.subarray(body, body + size) }
    at = body + size + size % 2
  }
  throw new Error(`${path} has no audio that this example can read.`)
}
