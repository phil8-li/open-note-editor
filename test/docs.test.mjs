// The documentation is checked like code: samples run and print what the page says, and names, codes, links, commands
// and counts are those of the package.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { dirname, join, normalize, resolve } from "node:path"
import test from "node:test"
import ts from "typescript"
import { build } from "esbuild"
import { findPins, setPins, wrongPins } from "../scripts/set-install-pin.mjs"
import { codeBlocks, pages, prose, read, root } from "./doc-samples.mjs"

const manifest = JSON.parse(read("package.json"))
const entity = JSON.parse(read("scripts/entity.json"))

/** Run a module inside the package, so that it imports the package by its name, as an app does. */
const run = code => new Promise((done, reject) => {
  const child = execFile(process.execPath, ["--input-type=module"], { cwd: root, timeout: 120_000 },
    (error, stdout, stderr) => error ? reject(new Error(`${stderr || error}\n${stdout}`)) : done(stdout))
  child.stdin.end(code)
})

test("each JavaScript sample runs and prints the text below it", async () => {
  let count = 0
  await Promise.all(pages.map(async file => {
    const page = read(file), blocks = codeBlocks(page)
    for (const [index, { language, text, end }] of blocks.entries()) {
      if (language !== "js") continue
      const next = blocks[index + 1]
      // Only one short line may stand between a sample and its output.
      const output = next?.language === "text" && /^\s*(?:[^\n]{0,80}:\s*)?$/.test(page.slice(end, next.start)) ? next.text
        : page.slice(end).match(/^\s*Expected output: `([^`]+)`/)?.[1].concat("\n")
      // A kept space at the end of a line is not visible on the page.
      const printed = (await run(text)).replace(/ +$/gm, "")
      assert.equal(printed, output, `${file}: sample ${index + 1}`)
      count++
    }
  }))
  assert.ok(count >= 10, `${count} samples`)
})

test("each TypeScript sample passes the type check of an app", () => {
  const samples = new Map()
  for (const file of pages) for (const [index, { language, text }] of codeBlocks(read(file)).entries()) {
    if ((language === "ts" || language === "tsx") && !text.includes("(snapshot)")) samples.set(resolve(root, `.sample-${file.replace(/\W/g, "-")}-${index}.${language}`), `${text}\nexport {}\n`)
  }
  assert.ok(samples.size >= 8, `${samples.size} samples`)
  const styles = resolve(root, ".sample-styles.d.ts")
  samples.set(styles, 'declare module "*.css"\n')
  const options = {
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2023,
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], jsx: ts.JsxEmit.ReactJSX, strict: true, skipLibCheck: true, noEmit: true, types: ["react"],
  }
  const host = ts.createCompilerHost(options)
  const { getSourceFile, fileExists } = host
  host.getSourceFile = (name, ...rest) => samples.has(resolve(name)) ? ts.createSourceFile(name, samples.get(resolve(name)), ts.ScriptTarget.ES2023) : getSourceFile(name, ...rest)
  host.fileExists = name => samples.has(resolve(name)) || fileExists(name)
  const program = ts.createProgram([...samples.keys()], options, host)
  const problems = ts.getPreEmitDiagnostics(program).map(({ file, start, messageText }) =>
    `${file ? `${file.fileName.replace(root, "")}:${file.getLineAndCharacterOfPosition(start).line + 1}` : ""} ${ts.flattenDiagnosticMessageText(messageText, "\n")}`)
  assert.deepEqual(problems, [])
})

test("the list of public names is up to date", () => {
  execFileSync(process.execPath, [resolve(root, "scripts/export-index.mjs"), "--check"], { stdio: "pipe" })
})

test("the limits page has each error code", () => {
  const codes = [
    ...read("src/engine/errors.ts").matchAll(/^ {2}\| "([\w-]+)"/gm),
    ...read("src/sync.ts").match(/NoteSyncErrorCode = (.*)/)[1].matchAll(/"([\w-]+)"/g),
    ...read("src/voice.ts").match(/VoiceCaptureError = \{\s*code:([^]*?)message/)[1].matchAll(/"([\w-]+)"/g),
    ...read("src/use-voice-note.ts").match(/VoiceCaptureError\["code"\] \| (.*)/)[1].matchAll(/"([\w-]+)"/g),
  ].map(match => match[1])
  assert.ok(codes.length > 20, `${codes.length} codes`)
  const described = new Set([...read("docs/LIMITS.md").matchAll(/^\| `([\w-]+)` \|/gm)].map(match => match[1]))
  assert.deepEqual([...new Set(codes)].filter(code => !described.has(code)), [])
  const reasons = [...read("src/engine/proposals.ts").match(/reason: (.*)/)[1].matchAll(/"([\w-]+)"/g)].map(match => match[1])
  assert.match(read("docs/ENGINE.md"), /older.*move.*empty anchor.*refused.*recreate/i)
  assert.match(read("docs/ENGINE.md"), /older.*insertion proposals.*empty base.*refused.*recreate/i)
  for (const reason of reasons) assert.ok(read("docs/ENGINE.md").includes(`| \`${reason}\` |`), reason)
  for (const [, reason] of read("src/sync.ts").match(/ {2}reason: (.*)/)[1].matchAll(/"([\w-]+)"/g)) assert.ok(read("docs/SYNC.md").includes(`| \`${reason}\` |`), reason)
})

test("links and headings in the documentation exist", () => {
  const slug = heading => heading.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replaceAll(" ", "-")
  const headings = file => [...prose(read(file)).matchAll(/^#+ (.+)$/gm)].map(match => slug(match[1]))
  const github = "https://github.com/phil8-li/open-note-editor/blob/main/"
  for (const file of [...pages, "site/llms.txt"]) {
    for (const [, link] of prose(read(file)).replace(/`[^`\n]*`/g, "``").matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(link) && !link.startsWith(github)) continue
      const [path, anchor] = link.replace(github, "").split("#")
      const target = link.startsWith(github) ? path : path ? normalize(join(dirname(file), path)).replaceAll("\\", "/") : file
      assert.ok(existsSync(resolve(root, target)), `${file}: ${link}`)
      if (anchor) assert.ok(headings(target).includes(anchor), `${file}: no heading for ${link}`)
    }
  }
})

test("commands and test files in the documentation exist", () => {
  for (const file of pages) {
    const page = read(file)
    for (const [, name] of page.matchAll(/npm run ([\w:]+)/g)) assert.ok(manifest.scripts[name], `${file}: npm run ${name}`)
    for (const [, path] of page.matchAll(/node (?:--[\w-]+ )?((?:scripts|examples)\/[\w-]+\.mjs)/g)) assert.ok(existsSync(resolve(root, path)), `${file}: node ${path}`)
  }
  const testing = read("docs/TESTING.md")
  const files = [...readdirSync(resolve(root, "test")), ...readdirSync(resolve(root, "test/browser")).map(file => `browser/${file}`)].filter(file => file.endsWith(".test.mjs"))
  for (const file of files) assert.ok(testing.includes(`\`${file.replace(".test.mjs", "")}\``), `docs/TESTING.md: ${file}`)
})

test("versions, entries and counts in the documentation and on the site are those of the package", async () => {
  const names = {}
  for (const [entry, value] of Object.entries(manifest.exports)) {
    if (!value.default) continue
    const { metafile } = await build({
      absWorkingDir: root, entryPoints: [value.default], bundle: true, packages: "external", platform: "neutral", format: "esm", metafile: true, write: false,
    })
    names[entry] = Object.values(metafile.outputs)[0].exports.length
  }
  const api = read("docs/API.md")
  if (!manifest.exports["./comments"]) {
    assert.doesNotMatch(api, /the comments entry/i)
    assert.doesNotMatch(read("CHANGELOG.md").split("\n## ", 2)[1], /the comments entry/i)
  }
  for (const [entry, count] of Object.entries(names)) {
    const row = api.split("\n").find(line => line.startsWith("| `") && line.split("|")[1].includes(`\`${entry}\``))
    assert.ok(row, `docs/API.md: ${entry}`)
    const at = [...row.split("|")[1].matchAll(/`([^`]+)`/g)].findIndex(match => match[1] === entry)
    assert.equal(Number(row.split("|")[2].split(",")[at]), count, `docs/API.md: names of ${entry}`)
    const fact = entity.entryPoints.find(({ path }) => path === manifest.name + entry.slice(1))
    if (fact) assert.equal(fact.runtimeExports, String(count), `scripts/entity.json: ${entry}`)
  }
  const { counts } = entity, scripts = Object.keys(names).length, all = Object.keys(manifest.exports).length
  const styles = Object.keys(manifest.exports).filter(entry => entry.endsWith(".css")).length
  assert.ok(api.includes(`${all} entries: ${scripts} with JavaScript, ${styles} stylesheets`))
  assert.deepEqual(
    [counts.packageExports, counts.jsExports, counts.cssExports, counts.packageFilesEntries, counts.rootRuntimeExports, counts.coreRuntimeExports, counts.reactRuntimeExports],
    [all, scripts, styles, manifest.files.length, names["."], names["./core"], names["./react"]],
  )
  assert.equal(counts.jsTestFiles, readdirSync(resolve(root, "test")).filter(file => file.endsWith(".test.mjs")).length, "scripts/entity.json: jsTestFiles")

  assert.equal(entity.softwareVersion, manifest.version)
  assert.equal(entity.githubDescription, manifest.description)
  assert.match(read("CHANGELOG.md"), new RegExp(`^## ${manifest.version.replaceAll(".", "\\.")}$`, "m"))
  assert.ok(read("README.md").includes(`version ${manifest.version}.`))
  const home = read("site/index.html")
  assert.equal(home.match(/\bdata-beat\b/g)?.length, 1, "one scroll story")
  const facts = home.match(/<ul [^>]*id="facts"[^>]*>(.*?)<\/ul>/s)?.[1]
  assert.equal(facts?.match(/<li>/g)?.length, 4, "four project facts")
  for (const text of [
    `MIT licensed, v${manifest.version}.</p>`,
    `<p class="facts-source">${counts.jsTestCases} JavaScript tests and ${counts.pythonTestCases} Python tests</p>`,
    `<li><b>${counts.featuredBlockTypes}</b> block types</li>`,
    `<li><b>${counts.maxSourceBlocks}</b> blocks in one format request</li>`,
  ]) assert.ok(home.includes(text), `site/index.html: ${text}`)
  for (const entry of [".", "./engine", "./core"]) {
    const row = home.split("\n").find(line => line.includes(`<th scope="row"><code>${entry}</code></th>`))
    assert.ok(row?.includes(`<td>${names[entry]}</td>`), `site/index.html: runtime exports for ${entry}`)
  }
  const guide = entity.faq.find(({ q }) => q.includes("contribute")).a
  assert.ok(guide.includes(`all ${counts.jsTestFiles} JavaScript test files / ${counts.jsTestCases} test cases`))

  const sizes = read("test/package-size.test.mjs"), agents = read("AGENTS.md")
  for (const [, limit] of sizes.matchAll(/, (\d+)\],$/gm)) assert.ok(agents.includes(Number(limit).toLocaleString("en-US")), `AGENTS.md: size limit ${limit}`)
})

test("every install address names one commit, and one command changes them all", () => {
  assert.deepEqual(wrongPins(entity.pins.openNoteEditor.sha), [])
  // Another commit of this repository in an install address must not stay behind, in any page and in any form.
  for (const file of [...pages, "site/llms.txt", "site/index.html", "site/compare/index.html", "site/compare/index.md"]) {
    const plain = read(file).replace(/<wbr>|<\/?span[^>]*>/g, "")
    const pins = [...plain.matchAll(/open-note-editor\/tar\.gz\/([0-9a-f]{7,40})/g)].map(match => match[1])
    assert.deepEqual(pins.filter(pin => pin !== entity.pins.openNoteEditor.sha), [], file)
  }
  const next = "0123456789abcdef0123456789abcdef01234567"
  for (const file of ["README.md", "scripts/entity.json", "site/index.html"]) {
    const before = read(file), after = setPins(before, next)
    assert.deepEqual([...new Set(findPins(after))], [next], file)
    assert.ok(!after.replaceAll("<wbr>", "").includes(entity.pins.openNoteEditor.sha), file)
    assert.equal(setPins(after, entity.pins.openNoteEditor.sha), before, file)
    // The two UI packages keep their own commits.
    for (const pin of [entity.pins.openDesignSystem, entity.pins.openIconLibrary]) assert.ok(after.replaceAll("<wbr>", "").includes(pin.sha), file)
  }
})

test("install instructions match entries in the pinned archive", () => {
  for (const file of ["README.md", "site/setup.md"]) {
    const content = read(file)
    assert.match(content, /Pinned commit[^\n]*\.\/library[^\n]*applyApprovedNoteProposal[^\n]*localHeadingPlan/, file)
    assert.doesNotMatch(content, /predates them/i, file)
  }
})

test("README storage keeps unreadable data and reports failed saves", async () => {
  const sample = codeBlocks(read("README.md")).find(b => b.language === "tsx").text
  const { outputFiles } = await build({
    stdin: { contents: sample, loader: "tsx" }, jsx: "automatic", format: "cjs", write: false,
  })
  const block = { type: "paragraph", content: "Keep" }
  const invalid = [null, false, 0, "text", [], {}, { type: null }, { type: true }, { type: 1 }, { type: [] }, { type: {} }]
  const malformed = invalid.flatMap(item => [[item], [item, block], [block, item]]).map(value => JSON.stringify(value))
  const valid = [[], [block], ...["custom", "paragraph", "heading", "quote", "table", "image", "video", "file", "audio", "codeBlock"]
    .map(type => [block, { type }])].map(value => JSON.stringify(value))
  for (const raw of ["{bad", "{}", "", null, ...malformed, ...valid]) {
    const data = new Map([["workshop", raw]])
    const storage = {
      getItem: key => data.get(key) ?? null,
      setItem(key, value) { if (raw === null) throw new Error("full"); data.set(key, value) },
    }
    let change, message
    const jsx = (_, props) => { if (props.onChange) change = props.onChange; return props }
    const exports = {}
    const load = name => name === "react/jsx-runtime" ? { jsx, jsxs: jsx } : {
      useState: init => [typeof init === "function" ? init() : init, value => { message = value }],
    }
    new Function("module", "require", "window", "localStorage", outputFiles[0].text)(exports, load, {}, storage)
    exports.exports.Notes()
    change({ blocks: [{ id: "a" }] })
    if (valid.includes(raw)) {
      assert.equal(data.get("workshop"), '[{"id":"a"}]')
      assert.ok(!data.has("workshop.recovery"))
      continue
    }
    assert.equal(data.get("workshop"), raw)
    if (raw === null) assert.match(message, /not saved/i)
    else assert.equal(data.get("workshop.recovery"), '[{"id":"a"}]')
  }
})
