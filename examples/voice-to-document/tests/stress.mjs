/**
 * Random schedules from a seed: `node tests/stress.mjs --rounds 1000 --seed 1`. `--only <seed>` runs one and prints it.
 * `--any-redo` also redoes while the undo waits for the network, which can show a limit in the README.
 */
import { parseArgs } from "node:util"
import { World, blocksOf, textOf } from "./world.mjs"

const POINTS = ["before the note changes", "after the note changed", "before the store", "after the store", "before the acknowledgement", "after the acknowledgement", "before the server has it", "after the server has it"]
const PERSONAL = ["undo", "redo", "restore", "speakerTypes", "cancel", "network"]

export async function schedule(seed, { crashes = true, anyRedo = false, log = () => {} } = {}) {
  const world = new World({ seed, blocks: 2 + seed % 5, crashes }), { rng } = world
  const plan = { offline: rng.chance(0.15), moves: rng.chance(0.6), splits: rng.chance(0.4), refuses: rng.chance(0.2), two: rng.chance(0.35), cancel: rng.chance(0.25), length: 4 + rng.int(12) }
  await world.open({ online: !plan.offline })
  const caret = () => { const { pos, text } = rng.pick(blocksOf(world.doc)); return pos + 2 + rng.pick([0, text.length, text.length, text.indexOf(" ")]) }
  await world.speak("a", plan.length, caret())
  if (plan.two) await world.speak("b", 1 + rng.int(plan.length), caret())
  let unsaved = false
  const live = () => [...world.recordings.values()].filter(({ wire }) => wire.length)
  /** Mostly the block where the speech goes. */
  const target = () => { const blocks = blocksOf(world.other.state.doc), aim = rng.pick([...world.recordings.values()]).aim(blocks); return (rng.chance(0.5) && aim) || rng.pick(blocks) }
  const actions = {
    deliver: [40, () => world.deliver(rng.pick(live()).id)],
    type: [8, () => world.type(world.other, "other", target())],
    add: [3, () => world.add(target())],
    removeBlock: [3, () => world.removeBlock(target())],
    removeWord: [2, () => world.removeWord(target())],
    move: [plan.moves ? 4 : 0, () => world.move(target(), rng.pick(blocksOf(world.other.state.doc)))],
    split: [plan.splits ? 3 : 0, () => world.split(target())],
    syncOther: [12, () => world.syncOther()],
    sync: [6, () => world.act(() => world.online ? world.note.sync() : Promise.resolve())],
    network: [plan.offline ? 0 : 3, () => world.act(async () => { world.online = !world.online; world.note.setOnline(world.online) })],
    lost: [3, () => { world.fault = rng.pick(["request lost", "answer lost"]) }],
    // Undo of typing belongs to the editor, and its history ends with the page. The scenarios have it.
    speakerTypes: [3, () => world.act(async () => { world.type(world.note.view, "speaker", rng.pick(blocksOf(world.doc)), false) })],
    undo: [4, () => world.undo()],
    redo: [3, () => (anyRedo || world.note.status().unsent === 0) && world.redo()],
    refuse: [plan.refuses ? 3 : 0, () => { world.refuse = !world.refuse }],
    cancel: [plan.cancel ? 2 : 0, () => { const entry = rng.pick(live()); return world.act(() => world.note.cancel(entry.id)) }],
    restore: [2, () => { const conflict = world.note.status().conflicts.filter(({ text }) => text).sort((left, right) => left.text < right.text ? -1 : 1)[0]; if (conflict) return world.restore(conflict) }],
    crash: [8, () => { const point = rng.pick(POINTS); if (!world.fault && !world.note.status().syncError && !unsaved) world.armed = point }],
  }
  const all = Object.entries(actions).flatMap(([name, [weight]]) => Array(weight).fill(name))
  for (let step = 0; step < 400 && live().length; step++) {
    const name = rng.pick(all)
    log(step, name)
    // The crashes hit the way of the speech. What a person did in the last moment before a crash is not stored yet, and can be lost.
    const personal = PERSONAL.includes(name), { armed } = world
    if (personal) world.armed = null
    await actions[name][1]()
    if (personal) world.armed = armed
    // Work of the person that the store refused is not safe, and the status says so. A crash there would prove nothing.
    if (world.note.status().saved) unsaved = false
    else if (personal) { unsaved = true; world.armed = null }
    log("   ", world.armed ?? "", JSON.stringify(textOf(world.doc)))
  }
  await world.finish()
  return Object.assign(world, { plan })
}

/** One line for each invariant, with the kinds of problems that break it. */
export const INVARIANTS = [
  ["Each final sentence is in the note once, or in a reported conflict", ["lost", "duplicate"]],
  ["Sentences stand in the order of the recording, behind the place where it started", ["misplaced"]],
  ["No word that a person typed is lost", ["collaborator"]],
  ["One undo removes one sentence and nothing else, and redo brings it back", ["undo"]],
  ["After a crash at any step the note is the same as without the crash", ["crash"]],
  ["No preview is in the note, in the store or left at the end, and each gap is in the list with its time", ["preview", "gap"]],
  ["All devices have the document of the server", ["converge"]],
]

export async function run(rounds, first, report = () => {}, options = {}) {
  const total = { rounds, twins: 0, problems: [], words: 0, spoken: 0 }, counts = {}
  for (let seed = first; seed < first + rounds; seed++) {
    const world = await schedule(seed, options)
    for (const problem of world.problems) total.problems.push({ seed, ...problem })
    // The same schedule without a crash. A store that refused makes the two runs lose different, unsaved work.
    if (world.counts.crashes && !world.counts.refused && !world.uneven) {
      const twin = await schedule(seed, { ...options, crashes: false })
      total.twins++
      if (twin.picture() !== world.picture()) total.problems.push({ seed, kind: "crash", detail: "The note differs from the run without a crash." })
    }
    for (const [name, value] of Object.entries(world.counts)) counts[name] = (counts[name] ?? 0) + value
    for (const { owner } of world.words.values()) if (owner === "speech") total.spoken++; else total.words++
    if ((seed - first + 1) % 500 === 0) report(`${seed - first + 1} schedules, ${total.problems.length} problems`)
  }
  // A check that looked at nothing proves nothing.
  for (const name of rounds >= 100 ? ["undo", "redo", "common"] : []) if (!counts[name]) total.problems.push({ seed: first, kind: "undo", detail: `No ${name === "common" ? "undo of a repeated sentence" : name} happened in ${rounds} schedules.` })
  return { ...total, counts }
}

export function print({ rounds, twins, problems, words, spoken, counts }) {
  const checks = [`${spoken} words and ${counts.commons} of repeated sentences, ${counts.reported} words reported, ${counts.mistaken} typed repeated words lost in the sync, see the README`, `${counts.placed} places`, `${words} words, ${counts.twice} are there twice`, `${counts.undo} undo, ${counts.redo} redo, ${counts.common} of them of a repeated sentence, ${counts.returned} words came back in a sync, ${counts.redone} are there twice after a redo, ${counts.unfound} times an undo did not find a sentence`, `${counts.crashes} crashes, ${twins} schedules compared`, `${counts.partials} partials`, `${rounds} schedules`]
  for (const [i, [name, kinds]] of INVARIANTS.entries()) {
    const found = problems.filter(({ kind }) => kinds.includes(kind))
    console.log(`${found.length ? "FAIL" : "ok  "} ${name} (${checks[i]}): ${found.length} problems`)
    for (const { seed, kind, detail } of found.slice(0, 3)) console.log(`       seed ${seed}, ${kind}: ${detail}`)
  }
  return problems.length === 0
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { rounds: { type: "string", default: "1000" }, seed: { type: "string", default: "1" }, only: { type: "string" }, "any-redo": { type: "boolean", default: false } } }), options = { anyRedo: values["any-redo"] }
  if (values.only) {
    const world = await schedule(Number(values.only), { ...options, log: console.log })
    console.log(world.plan, world.problems)
  } else {
    const started = performance.now(), result = await run(Number(values.rounds), Number(values.seed), console.error, options)
    if (!print(result)) process.exitCode = 1
    console.log(`${values.rounds} schedules from seed ${values.seed} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
  }
}
