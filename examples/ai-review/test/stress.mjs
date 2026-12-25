/**
 * Seeded stress runner (`npm run stress -- --rounds 1000 --seed 1`).
 */
import { createCounters, formatInvariantLines, runSeededSchedule } from "./invariants.mjs"

function parseArgs(argv) {
  let rounds = 1000
  let seed = 1
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--rounds" && argv[i + 1]) rounds = Number(argv[++i])
    else if (argv[i] === "--seed" && argv[i + 1]) seed = Number(argv[++i])
  }
  return { rounds, seed }
}

const { rounds, seed } = parseArgs(process.argv.slice(2))
const counters = createCounters()
const t0 = performance.now()

for (let i = 0; i < rounds; i++) {
  await runSeededSchedule(seed + i, counters)
}

const elapsedMs = (performance.now() - t0).toFixed(0)
for (const line of formatInvariantLines(counters)) console.log(line)
console.log(`STRESS PASS: ${rounds} seeded schedules (seed=${seed}) in ${elapsedMs} ms`)
