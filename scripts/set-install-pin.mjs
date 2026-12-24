#!/usr/bin/env node
// Sets the commit that every install command of this repository names.
//
//   node scripts/set-install-pin.mjs <40-character commit>          # write README, scripts/entity.json, site/index.html, then the generated files
//   node scripts/set-install-pin.mjs <40-character commit> --check  # exit 1 when a place names another commit
//   node scripts/set-install-pin.mjs --check                        # the same, against the commit in scripts/entity.json
//
// A commit cannot name itself. So set the pin in the last commit, to the commit before it.
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const sources = ["README.md", "scripts/entity.json", "site/index.html"]
const generated = ["site/index.md", "site/setup.md", "site/llms.txt", "site/compare/index.html"]
const read = file => readFileSync(resolve(root, file), "utf8")

/**
 * A commit of this repository in the four forms it has: in the archive address, the same with `<wbr>` tags in the page,
 * the `sha` of the pin, and the "Pinned commit" line. The pins of the two UI packages do not match.
 */
const PIN = /(phil8-li\/open-note-editor\/tar\.gz\/|phil8-li\/<\/span><wbr><span class="t-seg">open-note-editor\/<\/span><wbr>tar\.gz\/<wbr>|"repo": "phil8-li\/open-note-editor",\s*"sha": "|[Pp]inned (?:`open-note-editor` )?commit:\**\s`)([0-9a-f]{20})(<wbr>)?([0-9a-f]{20})(?![0-9a-f])/g

export const findPins = text => [...text.matchAll(PIN)].map(match => match[2] + match[4])
export const setPins = (text, sha) => text.replace(PIN, (_, before, _first, split = "") => before + sha.slice(0, 20) + split + sha.slice(20))

/** Every place that names another commit than `sha`, or that names none. */
export function wrongPins(sha) {
  return [...sources, ...generated].flatMap(file => {
    const pins = findPins(read(file))
    return pins.length ? pins.filter(pin => pin !== sha).map(pin => `${file}: ${pin}`) : [`${file}: no install address`]
  })
}

/** The entry points that the documents import but the package of that commit does not have. */
function missingEntries(sha) {
  const { exports } = JSON.parse(execFileSync("git", ["show", `${sha}:package.json`], { cwd: root, encoding: "utf8" }))
  const used = new Set(["README.md", "INTEGRATION.md", "docs/ENGINE.md", "docs/SYNC.md", "docs/VOICE.md", "docs/API.md"]
    .flatMap(file => [...read(file).matchAll(/(?:from|import) "@phil8-li\/open-note-editor(\/[\w.-]+)?"/g)].map(match => `.${match[1] ?? ""}`)))
  return [...used].filter(entry => !(entry in exports))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), check = args.includes("--check"), given = args.find(arg => arg !== "--check")
  const sha = given ?? (check ? JSON.parse(read("scripts/entity.json")).pins.openNoteEditor.sha : "")
  const stop = message => { console.error(message); process.exit(1) }
  if (!/^[0-9a-f]{40}$/.test(sha)) stop("Give the full 40-character commit: node scripts/set-install-pin.mjs <commit> [--check]")
  if (!check) {
    let missing
    try { missing = missingEntries(sha) } catch { stop(`This clone has no commit ${sha}. Fetch it, or check the number.`) }
    if (missing.length) stop(`Commit ${sha} does not have ${missing.join(", ")}, which the documents import. Choose a newer commit.`)
    for (const file of sources) writeFileSync(resolve(root, file), setPins(read(file), sha))
    execFileSync(process.execPath, [resolve(root, "scripts/aeo-gen.mjs")], { stdio: "inherit" })
  }
  const wrong = wrongPins(sha)
  if (wrong.length) stop(`These places do not name ${sha}:\n${wrong.join("\n")}`)
  console.log(`Every install address names ${sha}.`)
}
