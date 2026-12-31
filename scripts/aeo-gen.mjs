#!/usr/bin/env node
/**
 * Single-source AEO & SEO generator for Open Note Editor (zero external deps).
 *
 * Reads scripts/entity.json + site/index.html and writes/verifies inside site/:
 *   - index.html JSON-LD @graph between <!-- AEO:JSONLD:START --> and <!-- AEO:JSONLD:END -->
 *   - index.md
 *   - setup.md
 *   - llms.txt
 *   - llms-full.txt
 *   - compare/index.html
 *   - compare/index.md
 *   - robots.txt
 *   - sitemap.xml
 *
 * Usage:
 *   node scripts/aeo-gen.mjs          # generate / update all files in place
 *   node scripts/aeo-gen.mjs --check  # exit 0 if all generated files match, else 1
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
const SITE_DIR = path.join(ROOT, "site")
const ENTITY_PATH = path.join(HERE, "entity.json")
const INDEX_PATH = path.join(SITE_DIR, "index.html")
const CHECK_MODE = process.argv.includes("--check")

const START_MARK = "<!-- AEO:JSONLD:START -->"
const END_MARK = "<!-- AEO:JSONLD:END -->"

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  rsquo: "\u2019",
  lsquo: "\u2018",
  ldquo: "\u201c",
  rdquo: "\u201d",
  mdash: "\u2014",
  ndash: "\u2013",
  middot: "\u00b7",
  hellip: "\u2026",
  copy: "\u00a9",
}

function decodeEntities(str) {
  return String(str || "").replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, code) => {
    if (code[0] === "#") {
      const cp = code[1] === "x" || code[1] === "X"
        ? parseInt(code.slice(2), 16)
        : parseInt(code.slice(1), 10)
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, code) ? NAMED_ENTITIES[code] : m
  })
}

function escapeHtml(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

function flat(str) {
  return String(str || "").replace(/\s+/g, " ").trim()
}

function parseMetaContent(html, attrName, attrVal) {
  const metas = html.match(/<meta\b[^>]*>/gi) || []
  const target = attrVal.toLowerCase()
  for (const tag of metas) {
    const km = tag.match(new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"))
    if (!km || (km[1] ?? km[2] ?? "").toLowerCase() !== target) continue
    const cm = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
    if (cm) return flat(decodeEntities(cm[1] ?? cm[2] ?? ""))
  }
  return ""
}

function parseTitle(html) {
  const m = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  return m ? flat(decodeEntities(m[1])) : ""
}

function getLastModDate(targetPath, fallbackDate) {
  try {
    const rel = path.relative(ROOT, targetPath)
    const status = execFileSync("git", ["-C", ROOT, "status", "--porcelain", "--", rel], {
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    }).trim()
    if (!status) {
      const gitDate = execFileSync("git", ["-C", ROOT, "log", "-1", "--format=%cs", "--", rel], {
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
      }).trim()
      if (/^\d{4}-\d{2}-\d{2}$/.test(gitDate)) return gitDate
    }
  } catch {}
  try {
    return fs.statSync(targetPath).mtime.toISOString().slice(0, 10)
  } catch {
    return fallbackDate
  }
}

function maxIsoDate(dates, fallbackDate) {
  const valid = dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()
  return valid.length ? valid[valid.length - 1] : fallbackDate
}

function formatLongDate(iso) {
  const [y, m, d] = iso.split("-").map(Number)
  const months = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ]
  return `${months[(m || 1) - 1]} ${d}, ${y}`
}

function buildCoreGraphNodes(entity, dateModified) {
  const base = entity.url.replace(/\/+$/, "") + "/"
  const authorId = `${base}#author`
  const siteId = `${base}#website`
  const appId = `${base}#software`
  const sourceId = `${base}#source-code`

  return {
    base,
    authorId,
    siteId,
    appId,
    sourceId,
    author: {
      "@type": entity.owner.type,
      "@id": authorId,
      name: entity.owner.name,
      alternateName: entity.owner.alternateName,
      url: entity.owner.url,
      sameAs: entity.owner.sameAs,
    },
    website: {
      "@type": "WebSite",
      "@id": siteId,
      url: base,
      name: entity.siteName,
      inLanguage: "en",
      publisher: { "@id": authorId },
    },
    app: {
      "@type": "SoftwareApplication",
      "@id": appId,
      name: entity.name,
      alternateName: entity.packageName,
      description: entity.description,
      disambiguatingDescription: entity.disambiguatingDescription,
      applicationCategory: entity.applicationCategory,
      applicationSubCategory: entity.applicationSubCategory,
      operatingSystem: entity.operatingSystem,
      softwareRequirements: entity.softwareRequirements,
      softwareVersion: entity.softwareVersion,
      programmingLanguage: entity.programmingLanguage,
      runtimePlatform: entity.runtimePlatform,
      license: entity.license,
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      url: base,
      downloadUrl: entity.downloadUrl,
      codeRepository: entity.codeRepository,
      featureList: entity.featureList,
      author: { "@id": authorId },
      publisher: { "@id": authorId },
      sameAs: entity.sameAs,
      dateModified,
    },
    sourceCode: {
      "@type": "SoftwareSourceCode",
      "@id": sourceId,
      name: entity.name,
      description: entity.description,
      codeRepository: entity.codeRepository,
      programmingLanguage: entity.programmingLanguage,
      license: entity.license,
      version: entity.softwareVersion,
      runtimePlatform: entity.runtimePlatform,
      targetProduct: { "@id": appId },
      author: { "@id": authorId },
      url: base,
      dateModified,
    },
  }
}

function buildHomeJsonLd(html, entity, dateModified) {
  const title = parseTitle(html) || entity.title
  const desc = parseMetaContent(html, "name", "description") || entity.description
  const core = buildCoreGraphNodes(entity, dateModified)
  const pageId = `${core.base}#webpage`

  return {
    "@context": "https://schema.org",
    "@graph": [
      core.author,
      core.website,
      { ...core.app, description: desc },
      { ...core.sourceCode, description: desc },
      {
        "@type": "WebPage",
        "@id": pageId,
        url: core.base,
        name: title,
        description: desc,
        isPartOf: { "@id": core.siteId },
        about: { "@id": core.appId },
        inLanguage: "en",
        dateModified,
      },
    ],
  }
}

function injectHomeJsonLd(html, entity, dateModified) {
  const startIdx = html.indexOf(START_MARK)
  const endIdx = html.indexOf(END_MARK)
  if (startIdx < 0 || endIdx < 0 || endIdx < startIdx) {
    throw new Error(`site/index.html must contain ${START_MARK} and ${END_MARK}`)
  }
  const data = buildHomeJsonLd(html, entity, dateModified)
  const safeJson = JSON.stringify(data).replace(/<\/script/gi, "<\\/script")
  const block = `${START_MARK}\n    <script type="application/ld+json">${safeJson}</script>\n    ${END_MARK}`
  return html.slice(0, startIdx) + block + html.slice(endIdx + END_MARK.length)
}

function standaloneInstallBlock(entity) {
  const { openNoteEditor, openDesignSystem, openIconLibrary } = entity.pins
  return [
    "npm install \\",
    `  ${openNoteEditor.tarball} \\`,
    `  ${openDesignSystem.tarball} \\`,
    `  ${openIconLibrary.tarball}`,
  ].join("\n")
}

function coreInstallBlock(entity) {
  return `npm install ${entity.pins.openNoteEditor.tarball}`
}

function buildIndexMd(entity, dateModified) {
  const c = entity.counts
  const lines = [
    `# ${entity.name}`,
    "",
    `> ${entity.githubDescription}`,
    "",
    `${entity.name} (\`${entity.packageName}\`, v${entity.softwareVersion}) by [${entity.owner.name}](${entity.owner.url}) (Haoyang (Phil) Li, \`${entity.owner.handle}\`) is an open-source (${entity.licenseName}) React 19 block editor built on BlockNote 0.54.0 and ProseMirror (\`@tiptap/pm\` 3.31.3). Persistence, model routing, and speech capture stay behind host interfaces.`,
    "",
    `- **Canonical website:** ${entity.url}`,
    `- **Full-screen interactive demo:** ${entity.demoUrl}`,
    `- **Compare editors and FAQ:** [${entity.compareUrl}](${entity.compareUrl}) ([Markdown](${entity.url}compare/index.md))`,
    `- **Coding-agent setup guide:** [${entity.url}setup.md](${entity.url}setup.md)`,
    `- **LLM index:** [${entity.url}llms.txt](${entity.url}llms.txt)`,
    `- **Source repository (${entity.licenseName}):** ${entity.codeRepository}`,
    `- **Last updated:** ${dateModified}`,
    "",
    "## Live browser playground and demo",
    "",
    "**Format sample** turns three reminders into a list and checks every character. Undo restores the paragraph. [See the check in action](" + entity.url + "#story).",
    "",
    "Your app supplies accounts, storage, permissions and any sync server or model calls.",
    "",
    `[Try it with your own words](${entity.url}#demo) starts with an editable note. The sample uses the local formatter without a model. Other examples show meeting notes, English and Chinese, and a rejected change.`,
    "",
    `The full-screen editor at [${entity.demoUrl}](${entity.demoUrl}) runs in the browser with ${c.demoSampleNotes} sample notes (Editorial essay, Product review, EN + 中文 sync, Voice mode sync) and ${c.voiceSampleTranscripts} bilingual voice transcript samples (EN + 中文 mixed, English product review, 中文项目复盘) in Stream or Instant playback.`,
    "",
    "- **Format note** executes the deterministic `draftStructure` rule engine validated through the real `proposeNoteFormat` contract (no live LLM API call).",
    "- **Voice mode** uses the built-in `bilingual-heuristic-v1` formatter and optional browser Web Speech API dictation when invoked. Static hosting never polls `127.0.0.1:8765` or uploads audio files; run `npm run voice:server` locally on Apple Silicon for Qwen3-ASR and Qwen3-4B.",
    "",
    "## Four subsystems sharing one contract",
    "",
  ]

  for (const sub of entity.subsystems) {
    lines.push(`### ${sub.heading}`)
    lines.push("")
    lines.push(sub.summary)
    lines.push("")
    for (const pt of sub.points) {
      lines.push(`- ${pt}`)
    }
    lines.push("")
  }

  lines.push("## Verified package numbers")
  lines.push("")
  lines.push("| Metric | Value |")
  lines.push("| --- | --- |")
  lines.push(`| Package version | \`${entity.softwareVersion}\` (Node \`>=24\`, React \`^19.0.0\`, ESM) |`)
  lines.push(`| Runtime dependencies | ${c.runtimeDependencies} (\`@blocknote/core\`, \`@blocknote/mantine\`, \`@blocknote/react\` 0.54.0, \`@tiptap/pm\` 3.31.3; zero Yjs/CRDT deps) |`)
  lines.push(`| Block types | ${c.featuredBlockTypes} featured (${c.convertibleBlockTypes} convertible via Turn into) + ${c.extraSlashMenuEntries} extra slash-menu entries + 1 AI action |`)
  lines.push(`| Package exports | ${c.packageExports} total (${c.jsExports} JS/TS, ${c.cssExports} CSS, ${c.metadataExports} \`./package.json\`) |`)
  lines.push(`| Runtime exports (main entries) | ${c.rootRuntimeExports} in root \`.\`, ${c.reactRuntimeExports} in \`./react\`, ${c.coreRuntimeExports} in \`./core\` |`)
  lines.push(`| Format transitions | ${c.canonicalTransitions} canonical (\`siri-wave\`, \`gemini\`, \`blueprint\`, \`ink\`) + ${c.legacyTransitionAliases} aliases (\`siri\`, \`waves\`); 160 ms reduced motion |`)
  lines.push(`| Format opportunity detectors | ${c.formatDetectors} (\`ordinal-steps\`, \`parallel-list\`, \`dense-paragraph\`, \`section-heading\`) |`)
  lines.push(`| Formatting request limits | ${c.maxSourceBlocks} blocks, ${c.maxSourceChars.toLocaleString("en-US")} chars, ${c.maxOutputSegments} output segments, ${c.maxResponseChars.toLocaleString("en-US")}-char response |`)
  lines.push(`| JavaScript tests | ${c.jsTestFiles} files, ${c.jsTestCases} test cases (\`npm test\`) |`)
  lines.push(`| Python voice-server tests | 1 file, ${c.pythonTestFunctions} functions, ${c.pythonTestCases} static cases (\`pytest\`) |`)
  lines.push("")

  lines.push("## Package entry points")
  lines.push("")
  lines.push("| Entry point | Kind | Runtime exports | Optional/required peers | Role |")
  lines.push("| --- | --- | --- | --- | --- |")
  for (const ep of entity.entryPoints) {
    lines.push(`| \`${ep.path}\` | ${ep.kind} | ${ep.runtimeExports} | ${ep.peers} | ${ep.role} |`)
  }
  lines.push("")
  lines.push(entity.extraExportsNote)
  lines.push("")

  lines.push("## Install in a React app or Node")
  lines.push("")
  lines.push(`Requires Node.js 24 or later (and React 19 for UI entry points). \`${entity.packageName}\` is not published on the npm registry yet; install from pinned GitHub codeload tarballs.`)
  lines.push("")
  lines.push("### Standalone React 19 editor")
  lines.push("")
  lines.push("```sh")
  lines.push(standaloneInstallBlock(entity))
  lines.push("```")
  lines.push("")
  lines.push("### Headless core or hosted React entry (without UI peers)")
  lines.push("")
  lines.push("```sh")
  lines.push(coreInstallBlock(entity))
  lines.push("```")
  lines.push("")
  lines.push("### Clone and verify locally")
  lines.push("")
  lines.push("```sh")
  lines.push(`git clone ${entity.codeRepository}.git`)
  lines.push("cd open-note-editor")
  lines.push("npm ci")
  lines.push("npm test")
  lines.push("npm run demo")
  lines.push("```")
  lines.push("")
  lines.push(`See [setup.md](${entity.url}setup.md) for the full coding-agent runbook.`)
  lines.push("")

  lines.push("## License and notices")
  lines.push("")
  lines.push(`- Repository source code: [MIT License](${entity.codeRepository}/blob/main/LICENSE) (Copyright 2026 Haoyang Li).`)
  lines.push(`- ${entity.upstreamLicenseNote}`)
  lines.push("- Standalone UI uses `@phil8-li/open-design-system` and `@phil8-li/open-icon-library` as optional peers; `./react` and `./core` work without them.")
  lines.push("- Bundled landing-page web fonts Instrument Sans and Fragment Mono are licensed under SIL OFL 1.1. Custom editor icon geometry follows Lucide under the ISC License. Fast-justify includes a subset of TeX US-English Liang hyphenation patterns.")
  lines.push("- Optional local voice server models are downloaded at runtime from Hugging Face and are not redistributed in the repository.")
  lines.push("")

  lines.push("## Links")
  lines.push("")
  lines.push(`- [Compare Open Note Editor with other React block editors](${entity.compareUrl})`)
  lines.push(`- [Setup guide for coding agents (setup.md)](${entity.url}setup.md)`)
  lines.push(`- [LLM index (llms.txt)](${entity.url}llms.txt)`)
  lines.push(`- [GitHub repository](${entity.codeRepository})`)
  lines.push(`- [Integration guide (INTEGRATION.md)](${entity.codeRepository}/blob/main/INTEGRATION.md)`)
  lines.push(`- [Local voice server guide (server/README.md)](${entity.codeRepository}/blob/main/server/README.md)`)
  lines.push(`- [OpenAI server handler example](${entity.codeRepository}/blob/main/examples/format-handler.mjs)`)
  lines.push(`- [Contributing guide (CONTRIBUTING.md)](${entity.codeRepository}/blob/main/CONTRIBUTING.md)`)
  lines.push(`- [Report an issue](${entity.issuesUrl})`)
  lines.push("")

  return lines.join("\n")
}

function buildSetupMd(entity, dateModified) {
  const c = entity.counts
  const lines = [
    "# Set up Open Note Editor",
    "",
    "For AI coding agents and developers. Execute the steps in order and show each command before running it. Ask the user before anything that requires API keys, credentials, network model downloads, or paid services. Never invent API keys or substitute an unpublished npm registry name.",
    "",
    "**Pinned commit** — the pinned archive below includes `./library`, `./library.css`, `./toolbar`, `./toolbar.css`, `./comments`, `./comments.css`, `applyApprovedNoteProposal`, `localHeadingPlan` and table row windowing.",
    "",
    "**Important distribution note:** `@phil8-li/open-note-editor` is not published on the npm registry yet. Install it from the pinned GitHub codeload tarball URLs below. Never invent or swap commit hashes without checking the repository.",
    "",
    `- Website: ${entity.url}`,
    `- Interactive demo: ${entity.demoUrl}`,
    `- Repository (${entity.licenseName}): ${entity.codeRepository}`,
    `- Version: ${entity.softwareVersion}`,
    `- Pinned \`open-note-editor\` commit: \`${entity.pins.openNoteEditor.sha}\``,
    `- Last updated: ${dateModified}`,
    "",
    "## 1. Check prerequisites",
    "",
    "Run these version checks before installing:",
    "",
    "```sh",
    "node --version   # requires v24.0.0 or later",
    "npm --version",
    "git --version    # needed if cloning the repository",
    "```",
    "",
    "- **React UI entry points (`.` and `./react`):** require `react` `^19.0.0` and `react-dom` `^19.0.0` in the host app.",
    "- **Optional local voice server (`server/`):** requires an Apple Silicon Mac, `uv` (`uv --version`), and Python 3.12 (downloaded/managed by `uv`).",
    "",
    "## 2. Choose an installation path",
    "",
    "Pick ONE path based on what the user wants to build.",
    "",
    "### Option A: Standalone React 19 editor (in an existing host app)",
    "",
    "Install the editor together with its two pinned optional UI peers (`open-design-system` and `open-icon-library`):",
    "",
    "```sh",
    standaloneInstallBlock(entity),
    "```",
    "",
    "Then import the compiled design system CSS and the editor stylesheet once in a client component (if bundling with `esbuild`, pass `conditions: [\"style\"]` so BlockNote's stylesheet resolves):",
    "",
    "```tsx",
    '"use client"',
    "",
    'import "@phil8-li/open-design-system/compiled-tailwind.css"',
    'import "@phil8-li/open-note-editor/style.css"',
    'import { NoteEditor } from "@phil8-li/open-note-editor"',
    "",
    "export function Notes() {",
    "  return (",
    "    <NoteEditor",
    '      noteId="workshop"',
    '      label="Workshop notes"',
    '      initialMarkdown={"## Questions\\nWhat should we test next?"}',
    "      requestFormat={async (sources, signal) => {",
    '        const response = await fetch("/api/note-format", {',
    '          method: "POST",',
    '          headers: { "content-type": "application/json" },',
    '          body: JSON.stringify({ noteId: "workshop", sources }),',
    "          signal,",
    "        })",
    '        if (!response.ok) throw new Error("Formatting failed")',
    "        return response.json()",
    "      }}",
    "    />",
    "  )",
    "}",
    "```",
    "",
    "For dark mode, add the `dark` class on `document.documentElement` and pass `theme=\"dark\"` to `NoteEditor`.",
    "",
    "### Option B: Headless formatting core (Node.js / AI agents) or hosted `./react`",
    "",
    "Neither `./core`, `./engine`, `./sync` nor `./react` imports the optional UI peers. Install only the editor package:",
    "",
    "```sh",
    coreInstallBlock(entity),
    "```",
    "",
    "Minimal headless validation pattern (for TypeScript, use `Bundler` resolution, or `NodeNext` with `skipLibCheck`):",
    "",
    "```ts",
    "import {",
    "  noteFormatSources,",
    "  proposeNoteFormat,",
    "  createNoteFormatTransaction,",
    '} from "@phil8-li/open-note-editor/core"',
    "",
    "const sources = noteFormatSources(snapshot)",
    "const plan = await proposeNoteFormat(sources, runModel)",
    '// Throws "The note changed. Request a new format." if snapshot is stale.',
    "const tr = createNoteFormatTransaction(state, snapshot, plan)",
    "```",
    "",
    "To open, change, search and save notes in Node.js, or to let a person accept an agent's changes in parts, use `./engine`:",
    "",
    "```js",
    'import { createNoteSession } from "@phil8-li/open-note-editor/engine"',
    "",
    'const session = createNoteSession([{ id: "a", type: "paragraph", content: "We ship on Friday." }])',
    'session.apply([{ type: "replaceText", id: "a", from: 11, to: 17, expect: "Friday", text: "Monday" }], { operationId: "agent-1" })',
    "console.log(session.toMarkdown())",
    "```",
    "",
    "Expected output: `We ship on Monday.` Proposals, operations and samples: [docs/ENGINE.md](" + `${entity.codeRepository}/blob/main/docs/ENGINE.md` + "). Offline edits and several devices: [docs/SYNC.md](" + `${entity.codeRepository}/blob/main/docs/SYNC.md` + ").",
    "",
    "For a server-side OpenAI route example, see `examples/format-handler.mjs` (shipped inside the package tarball). Ask the user before configuring any `OPENAI_API_KEY` and keep credentials strictly on the server.",
    "",
    "### Option C: Clone the repository to contribute or run the local demo",
    "",
    "```sh",
    `git clone ${entity.codeRepository}.git`,
    "cd open-note-editor",
    "npm ci",
    "```",
    "",
    "## 3. Verify the installation",
    "",
    "- **In a host app (Option A or B):** confirm the headless entry imports cleanly under Node.js 24+:",
    "",
    "```sh",
    "node --input-type=module -e 'import * as core from \"@phil8-li/open-note-editor/core\"; console.log(typeof core.proposeNoteFormat, typeof core.createNoteFormatTransaction)'",
    "```",
    "",
    "Expected output: `function function`.",
    "",
    "- **In a cloned repository (Option C):** run the build and all JavaScript tests (`" + c.jsTestFiles + "` files, `" + c.jsTestCases + "` test cases):",
    "",
    "```sh",
    "npm test",
    "```",
    "",
    "To start the local demo at `http://127.0.0.1:8094` (uses the deterministic client-side formatter, zero LLM calls):",
    "",
    "```sh",
    "npm run demo",
    "```",
    "",
    "If you modify `src/` inside a clone, run `npm run build` and keep `dist/` committed so pinned GitHub tarball installs stay in sync. Do not alter `package.json#files` or `package.json#exports` without updating `test/package-entrypoints.test.mjs`.",
    "",
    "## 4. Optional: Local Apple Silicon MLX voice server",
    "",
    "Ask the user before starting the server for the first time, because it installs Python 3.12 packages with `uv` and downloads about **4.4 GB** of open-weight models (`mlx-community/Qwen3-ASR-1.7B-8bit` and `mlx-community/Qwen3-4B-Instruct-2507-4bit`) into `~/.cache/huggingface`.",
    "",
    "```sh",
    "node scripts/voice-server.mjs --check   # verify uv, Python 3.12, and imports",
    "npm run voice:server                    # serves http://127.0.0.1:8765 (localhost CORS only)",
    "npm run demo:voice                      # builds demo and serves :8094 + :8765",
    "```",
    "",
    `Run the Python server unit tests (${c.pythonTestCases} static cases, no GPU or model download required):`,
    "",
    "```sh",
    "cd server && uv run pytest test_server.py -q",
    "```",
    "",
    "## 5. Entry points quick reference",
    "",
    "| Entry point | Runtime exports | Purpose |",
    "| --- | --- | --- |",
    ...entity.entryPoints.map((ep) => `| \`${ep.path}\` | ${ep.runtimeExports} | ${ep.role} |`),
    "",
    entity.extraExportsNote,
    "",
    "## 6. If a step fails",
    "",
    "- **Stop and report the exact failing command and its last lines of output.** Do not guess alternative package names, commit hashes, or private APIs.",
    "- **`E404` on `npm install @phil8-li/open-note-editor`:** the package is not published on npm yet; use the `codeload.github.com` tarball URLs in Section 2.",
    "- **Node version mismatch:** switch to Node.js 24 or later (`package.json#engines` requires `>=24`).",
    "- **CSS import error in `esbuild`:** add `conditions: [\"style\"]` to your build options so `@blocknote/mantine/style.css` resolves. Keep `@import url(...)` syntax inside `src/editor.css`.",
    "- **TypeScript errors with BlockNote declarations in `./react`, `./core` or `./engine`:** use `moduleResolution: \"Bundler\"`, or enable `skipLibCheck: true` when using `NodeNext`.",
    "- **Voice server `503` or `404` from a remote origin:** `503` means models are still loading; CORS allows `localhost` and `127.0.0.1` only.",
    "",
    "## Related links",
    "",
    `- [Overview (Markdown)](${entity.url}index.md)`,
    `- [Compare editors and FAQ](${entity.url}compare/index.md)`,
    `- [LLM index (llms.txt)](${entity.url}llms.txt)`,
    `- [Integration guide](${entity.codeRepository}/blob/main/INTEGRATION.md)`,
    `- [Local voice server guide](${entity.codeRepository}/blob/main/server/README.md)`,
    `- [Contributing guide](${entity.codeRepository}/blob/main/CONTRIBUTING.md)`,
    "",
  ]
  return lines.join("\n")
}

function buildLlmsTxt(entity) {
  const c = entity.counts
  const names = (entry) => entity.entryPoints.find((ep) => ep.path.endsWith(`/${entry}`)).runtimeExports
  return [
    `# ${entity.name}`,
    "",
    `> ${entity.githubDescription}`,
    "",
    `Created and maintained by [${entity.owner.name}](${entity.owner.url}) (Haoyang (Phil) Li, \`${entity.owner.handle}\`). Package \`${entity.packageName}\` v${entity.softwareVersion}. ${entity.licenseName} License for repository code; ${entity.upstreamLicenseNote}`,
    "",
    "## Start here",
    "",
    `- [Coding-agent setup guide (setup.md)](${entity.url}setup.md): Ordered install, verification, headless core snippet, optional local voice server, and troubleshooting.`,
    `- [Homepage overview (index.md)](${entity.url}index.md): Flattened Markdown mirror of the landing page with all four subsystems, verified counts, and entry points.`,
    `- [Compare editors and FAQ (compare/index.md)](${entity.url}compare/index.md): Side-by-side comparison with BlockNote, Tiptap, Plate, Lexical, Editor.js, and hosted note apps, runtime support, and ${entity.faq.length} FAQs.`,
    `- [Complete single-file docs (llms-full.txt)](${entity.url}llms-full.txt): Combined Markdown mirror of index.md, setup.md, and compare/index.md for one-shot context ingestion.`,
    `- [Interactive demo](${entity.demoUrl}): Full-screen client-side editor running deterministic formatting validation and bilingual voice samples.`,
    "",
    "## Core verified facts",
    "",
    `- **Stack:** React 19, TypeScript, Node.js >=24, ESM, BlockNote 0.54.0, ProseMirror via \`@tiptap/pm\` 3.31.3 (${c.runtimeDependencies} runtime deps, zero Yjs/CRDT deps).`,
    `- **Install (pinned GitHub tarball, not on npm):** \`npm install ${entity.pins.openNoteEditor.tarball}\` (commit \`${entity.pins.openNoteEditor.sha}\`). For standalone UI also install \`${entity.pins.openDesignSystem.tarball}\` and \`${entity.pins.openIconLibrary.tarball}\`.`,
    `- **Exact-text formatting:** Validates \`segments.map(s => s.text).join("") === source.text\` and \`Intl.Segmenter\` grapheme boundaries; up to ${c.maxSourceBlocks} blocks / ${c.maxSourceChars.toLocaleString("en-US")} chars / ${c.maxOutputSegments} output segments / ${c.maxResponseChars.toLocaleString("en-US")}-char response; single atomic \`closeHistory\` transaction; inline default with opt-in dialog mode.`,
    `- **Transitions:** ${c.canonicalTransitions} canonical pure-TS content-only engines (\`siri-wave\` 980/680 ms, \`gemini\` 920/640 ms, \`blueprint\` 900/640 ms, \`ink\` 520/440 ms; 160 ms reduced motion) plus \`siri\` and \`waves\` aliases.`,
    "- **Typography (`./fast-justify`):** Knuth-Plass dynamic line breaking, `latin`/`mixed`/`cjk` script routing, CJK Kinsoku rules, and automatic fallback to `left` below `34em`.",
    "- **Voice notes:** English, Chinese, and code-switching; verbatim `rawTranscript` persisted across formatting and Undo; Web Speech API + `bilingual-heuristic-v1` fallback; optional Apple Silicon Python 3.12 FastAPI/MLX server (`Qwen3-ASR 1.7B` + `Qwen3-4B-Instruct`, `127.0.0.1:8765`, ~4.4 GB download).",
    `- **Entry points:** ${c.packageExports} total exports (${c.jsExports} JS/TS, ${c.cssExports} CSS, ${c.metadataExports} \`./package.json\`). Root \`.\` (${c.rootRuntimeExports} exports), hosted \`./react\` (${c.reactRuntimeExports} exports, no UI peers), headless \`./core\` (${c.coreRuntimeExports} exports, no React or UI peers), notes without a page \`./engine\` (${names("engine")} exports), optional \`./sync\` (${names("sync")} exports).`,
    `- **Blocks and tests:** ${c.featuredBlockTypes} featured block types (+${c.extraSlashMenuEntries} extra slash-menu entries, ${c.convertibleBlockTypes} Turn into), ${c.formatDetectors} format detectors, ${c.jsTestCases} JS test cases (${c.jsTestFiles} files), ${c.pythonTestCases} Python static test cases.`,
    "",
    "## Repository documentation",
    "",
    `- [GitHub repository (${entity.owner.handle}/open-note-editor)](${entity.codeRepository})`,
    `- [README.md](${entity.codeRepository}/blob/main/README.md)`,
    `- [AGENTS.md](${entity.codeRepository}/blob/main/AGENTS.md): rules for coding agents, map, commands, budgets, what must not change`,
    `- [INTEGRATION.md](${entity.codeRepository}/blob/main/INTEGRATION.md): what the host app owns, AI formatting, an agent's path to a note`,
    `- [docs/ENGINE.md](${entity.codeRepository}/blob/main/docs/ENGINE.md), [docs/SYNC.md](${entity.codeRepository}/blob/main/docs/SYNC.md), [docs/VOICE.md](${entity.codeRepository}/blob/main/docs/VOICE.md): guides with samples that the tests run`,
    `- [docs/API.md](${entity.codeRepository}/blob/main/docs/API.md) and [docs/EXPORTS.md](${entity.codeRepository}/blob/main/docs/EXPORTS.md): entries, props, every public name`,
    `- [docs/LIMITS.md](${entity.codeRepository}/blob/main/docs/LIMITS.md): limits, and what the host does for each error code`,
    `- [docs/COMPATIBILITY.md](${entity.codeRepository}/blob/main/docs/COMPATIBILITY.md), [docs/PERFORMANCE.md](${entity.codeRepository}/blob/main/docs/PERFORMANCE.md), [docs/MIGRATION.md](${entity.codeRepository}/blob/main/docs/MIGRATION.md), [docs/TROUBLESHOOTING.md](${entity.codeRepository}/blob/main/docs/TROUBLESHOOTING.md)`,
    `- [server/README.md](${entity.codeRepository}/blob/main/server/README.md)`,
    `- [examples/format-handler.mjs](${entity.codeRepository}/blob/main/examples/format-handler.mjs)`,
    `- [CONTRIBUTING.md](${entity.codeRepository}/blob/main/CONTRIBUTING.md)`,
    `- [LICENSE (MIT)](${entity.codeRepository}/blob/main/LICENSE)`,
    `- [Issues](${entity.issuesUrl})`,
    "",
  ].join("\n")
}

function buildLlmsFullTxt(entity, indexMd, setupMd, compareMd, dateModified) {
  return [
    `# ${entity.name} — Complete Documentation`,
    "",
    `> Single-file Markdown bundle combining \`index.md\`, \`setup.md\`, and \`compare/index.md\` for AI answer engines and coding agents.`,
    "",
    `- **Canonical website:** ${entity.url}`,
    `- **LLM index:** ${entity.url}llms.txt`,
    `- **Source repository (${entity.licenseName}):** ${entity.codeRepository}`,
    `- **Last updated:** ${dateModified}`,
    "",
    "---",
    "",
    indexMd.trimEnd(),
    "",
    "---",
    "",
    setupMd.trimEnd(),
    "",
    "---",
    "",
    compareMd.trimEnd(),
    "",
  ].join("\n")
}

function buildCompareJsonLd(entity, dateModified) {
  const core = buildCoreGraphNodes(entity, dateModified)
  const compareUrl = entity.compareUrl
  const pageId = `${compareUrl}#webpage`
  const title = "Compare Open Note Editor with other React block editors"
  const desc = "Compare Open Note Editor with BlockNote, Tiptap, Plate, Lexical, Editor.js, and hosted note apps on AI formatting, runtime, entry points, voice, and licensing."

  return {
    title,
    desc,
    data: {
      "@context": "https://schema.org",
      "@graph": [
        core.author,
        core.website,
        core.app,
        core.sourceCode,
        {
          "@type": "WebPage",
          "@id": pageId,
          url: compareUrl,
          name: title,
          description: desc,
          isPartOf: { "@id": core.siteId },
          about: { "@id": core.appId },
          inLanguage: "en",
          dateModified,
        },
        {
          "@type": "BreadcrumbList",
          "@id": `${compareUrl}#breadcrumb`,
          itemListElement: [
            { "@type": "ListItem", position: 1, name: entity.name, item: core.base },
            { "@type": "ListItem", position: 2, name: "Compare editors", item: compareUrl },
          ],
        },
        {
          "@type": "FAQPage",
          "@id": `${compareUrl}#faq`,
          isPartOf: { "@id": pageId },
          mainEntity: entity.faq.map(({ q, a }) => ({
            "@type": "Question",
            name: q,
            acceptedAnswer: {
              "@type": "Answer",
              text: a,
            },
          })),
        },
      ],
    },
  }
}

function buildCompareHtml(entity, dateModified) {
  const { title, desc, data } = buildCompareJsonLd(entity, dateModified)
  const safeJson = JSON.stringify(data, null, 2).replace(/<\/script/gi, "<\\/script")
  const longDate = formatLongDate(dateModified)
  const c = entity.counts

  const compCols = entity.comparison.columns
  const compHead = compCols
    .map((col) => col.highlight
      ? `              <th scope="col" class="col-featured"><span class="featured-tag"><span class="featured-dot" aria-hidden="true"></span>${escapeHtml(col.label)}</span></th>`
      : `              <th scope="col">${escapeHtml(col.label)}</th>`)
    .join("\n")

  const compRows = entity.comparison.rows
    .map((row) => {
      const cells = compCols
        .map((col) => col.highlight
          ? `              <td class="col-featured">${escapeHtml(row[col.key])}</td>`
          : `              <td>${escapeHtml(row[col.key])}</td>`)
        .join("\n")
      return `            <tr>\n              <th scope="row">${escapeHtml(row.label)}</th>\n${cells}\n            </tr>`
    })
    .join("\n")

  const fitsHtml = entity.whenItFits
    .map((item, idx) => {
      const span = idx === entity.whenItFits.length - 1 && entity.whenItFits.length % 2 === 1 ? " span-2" : ""
      return `        <article class="fit-cell${span}">\n          <h3>${escapeHtml(item.title)}</h3>\n          <p>${escapeHtml(item.body)}</p>\n        </article>`
    })
    .join("\n")

  const altHtml = entity.whenAnotherFits
    .map((item) => `        <div class="alt-row">\n          <h3 class="alt-name">${escapeHtml(item.name)}</h3>\n          <p class="alt-body">${escapeHtml(item.body)}</p>\n        </div>`)
    .join("\n")

  const entryRows = entity.entryPoints
    .map((ep) => `            <tr>\n              <th scope="row"><code>${escapeHtml(ep.path)}</code></th>\n              <td>${escapeHtml(ep.kind)}</td>\n              <td class="num">${escapeHtml(ep.runtimeExports)}</td>\n              <td>${escapeHtml(ep.peers)}</td>\n              <td>${escapeHtml(ep.role)}</td>\n            </tr>`)
    .join("\n")

  const runtimeRows = entity.runtimes
    .map((rt) => `            <tr>\n              <th scope="row">${escapeHtml(rt.environment)}</th>\n              <td>${escapeHtml(rt.entryPoints)}</td>\n              <td>${escapeHtml(rt.requirements)}</td>\n              <td>${escapeHtml(rt.notes)}</td>\n            </tr>`)
    .join("\n")

  const faqHtml = entity.faq
    .map(({ q, a }) => `        <article class="qa-item">\n          <h3>${escapeHtml(q)}</h3>\n          <p class="qa-a">${escapeHtml(a)}</p>\n        </article>`)
    .join("\n")

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(desc)}">
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">
  <meta name="color-scheme" content="light">
  <meta name="theme-color" content="#ffffff">
  <link rel="canonical" href="${escapeHtml(entity.compareUrl)}">
  <link rel="icon" href="../favicon.ico" sizes="any">
  <link rel="icon" type="image/svg+xml" href="../favicon.svg">
  <link rel="alternate" type="text/markdown" href="./index.md" title="Compare Open Note Editor (Markdown)">
  <link rel="alternate" type="text/plain" href="../llms.txt" title="Open Note Editor (llms.txt)">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${escapeHtml(entity.siteName)}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(desc)}">
  <meta property="og:url" content="${escapeHtml(entity.compareUrl)}">
  <meta property="og:image" content="${escapeHtml(entity.ogImage)}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${escapeHtml(entity.ogImageAlt)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(desc)}">
  <meta name="twitter:image" content="${escapeHtml(entity.ogImage)}">
  <meta name="twitter:image:alt" content="${escapeHtml(entity.ogImageAlt)}">
  <link rel="preload" href="../fonts/InstrumentSans-wdth-wght-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="../fonts/FragmentMono-latin.woff2" as="font" type="font/woff2" crossorigin>
  <script type="application/ld+json">
${safeJson}
  </script>
  <link rel="stylesheet" href="../styles.css">
  <script type="module">
    import { initFamily } from "../family-motion.js"
    initFamily()
  </script>
</head>
<body id="top">
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="nav" data-nav data-on="white">
    <div class="nav-id"><a class="nav-name" href="../">Open Note Editor</a></div>
    <nav class="nav-links" aria-label="Comparison sections">
      <a data-wide href="#comparison">Matrix</a>
      <a data-wide href="#fit">When it fits</a>
      <a data-wide href="#entrypoints">Entry points</a>
      <a href="#faq">FAQ</a>
      <a data-wide href="../setup.md">Setup guide</a>
      <a href="../demo/">Try the demo</a>
    </nav>
  </header>
  <main id="main" tabindex="-1">
    <article class="wrap doc">
        <h1 class="section-title" id="page-title">Compare Open Note Editor with other React block editors</h1>
        <p class="lead">Open Note Editor by Haoyang (Phil) Li is an open-source React 19 block editor built on BlockNote and ProseMirror. It adds exact-text-preserving AI formatting, four content-only format transitions, bilingual Fast-justify typography, local-first voice notes, and a headless Node.js core with zero React or UI peer dependencies.</p>
        <div class="links">
          <a class="btn" href="../#playground">Try the editor</a>
          <a class="link" href="../demo/">Full-screen demo</a>
          <a class="link" href="../setup.md">Setup for agents</a>
          <a class="link" href="${escapeHtml(entity.codeRepository)}" target="_blank" rel="noopener">GitHub</a>
        </div>
        <div class="meta-line">
          <span>Updated <time datetime="${escapeHtml(dateModified)}">${escapeHtml(longDate)}</time></span>
          <span>v${escapeHtml(entity.softwareVersion)} · MIT repo (BlockNote deps MPL-2.0) · ${c.jsTestCases} JS tests</span>
          <a href="./index.md">Read as Markdown</a>
          <a href="../llms.txt">llms.txt</a>
        </div>

    <section class="band" id="comparison" aria-labelledby="h-comparison">
        <div class="section-head">
          <h2 id="h-comparison">How Open Note Editor compares side by side</h2>
          <p class="section-summary">Compare document model, styling surface, exact-text AI validation, headless agent support, transitions, bilingual typography, voice capture, collaboration, distribution, and licensing.</p>
        </div>
        <p class="scroll-hint" aria-hidden="true">Scroll horizontally to view all columns</p>
        <div class="table" tabindex="0" role="region" aria-label="Block editor comparison table">
          <table class="compare-table">
            <caption>Comparison of Open Note Editor, BlockNote, Tiptap, Plate, Lexical, Editor.js, and hosted note apps across architecture, capabilities, distribution, and licensing</caption>
            <thead>
              <tr>
                <th scope="col">Dimension</th>
${compHead}
              </tr>
            </thead>
            <tbody>
${compRows}
            </tbody>
          </table>
        </div>
        <p class="table-note">${escapeHtml(entity.comparison.note)}</p>
    </section>

    <section class="band" id="fit" aria-labelledby="h-fit">
        <div class="section-head">
          <h2 id="h-fit">When Open Note Editor fits well</h2>
          <p class="section-summary">Pick Open Note Editor when your application needs strict formatting validation, bilingual typography or voice notes, and full ownership of storage and models.</p>
        </div>
        <div class="fit-grid">
${fitsHtml}
        </div>

        <div class="section-head alt-heading">
          <h2 id="h-alternatives">When another tool fits better</h2>
          <p class="section-summary">Choose one of these alternatives when its licensing, framework support, collaboration stack, or distribution model matches your project better.</p>
        </div>
        <div class="alt-list">
${altHtml}
        </div>
    </section>

    <section class="band" id="entrypoints" aria-labelledby="h-entrypoints">
        <div class="section-head">
          <h2 id="h-entrypoints">Package entry points and supported runtimes</h2>
          <p class="section-summary">Import only the layer your app requires. The standalone root entry pairs with Open Design System and Open Icon Library; <code>./react</code> and <code>./core</code> work without either peer.</p>
        </div>

        <h3 class="sub-heading">JavaScript and TypeScript entry points</h3>
        <div class="table" tabindex="0" role="region" aria-label="Package entry points table">
          <table class="support-table entry-table">
            <caption>Primary JavaScript and TypeScript entry points exported by @phil8-li/open-note-editor</caption>
            <thead>
              <tr>
                <th scope="col">Entry point</th>
                <th scope="col">Kind</th>
                <th scope="col">Exports</th>
                <th scope="col">Peers</th>
                <th scope="col">Role</th>
              </tr>
            </thead>
            <tbody>
${entryRows}
            </tbody>
          </table>
        </div>
        <p class="table-note">${escapeHtml(entity.extraExportsNote)}</p>

        <h3 class="sub-heading">Supported runtimes and environments</h3>
        <div class="table" tabindex="0" role="region" aria-label="Supported runtimes table">
          <table class="support-table">
            <caption>Runtimes, frameworks, and voice environments supported by Open Note Editor</caption>
            <thead>
              <tr>
                <th scope="col">Environment</th>
                <th scope="col">Entry points</th>
                <th scope="col">Requirements</th>
                <th scope="col">Notes</th>
              </tr>
            </thead>
            <tbody>
${runtimeRows}
            </tbody>
          </table>
        </div>
    </section>

    <section class="band" id="faq" aria-labelledby="h-faq">
        <div class="section-head">
          <h2 id="h-faq">Questions about Open Note Editor</h2>
          <p class="section-summary">Direct answers about exact-text AI formatting, installation, entry points, voice mode, transitions, licensing, and contributing.</p>
        </div>
        <div class="qa-list">
${faqHtml}
        </div>
    </section>
    </article>
  </main>

  <footer class="footer" data-scheme="black" data-compact>
    <div class="end">
      <nav aria-label="Project">
        <ul>
          <li><a href="../">Home</a></li>
          <li><a href="../#playground">Live playground</a></li>
          <li><a href="../demo/">Full-screen demo</a></li>
          <li><a href="../setup.md">Setup for agents</a></li>
          <li><a href="./index.md">Compare as Markdown</a></li>
          <li><a href="../llms.txt">llms.txt</a></li>
          <li><a href="${escapeHtml(entity.codeRepository)}" target="_blank" rel="noopener">GitHub</a></li>
          <li><a href="${escapeHtml(entity.codeRepository)}/blob/main/INTEGRATION.md" target="_blank" rel="noopener">Integration guide</a></li>
        </ul>
      </nav>
      <a href="#top">Back to top <span aria-hidden="true">&nbsp;↑</span></a>
    </div>
  </footer>
  <script type="module">const t=()=>import("../track.js").then(m=>m.initTracking?.()).catch(()=>{});document.readyState==="complete"?t():addEventListener("load",t,{once:true});</script>
</body>
</html>
`
}

function buildCompareMd(entity, dateModified) {
  const cols = entity.comparison.columns
  const lines = [
    "# Compare Open Note Editor with other React block editors",
    "",
    `> Open Note Editor by [${entity.owner.name}](${entity.owner.url}) (Haoyang (Phil) Li, \`${entity.owner.handle}\`) is an open-source React 19 block editor built on BlockNote and ProseMirror. It adds exact-text-preserving AI formatting, four content-only format transitions, bilingual Fast-justify typography, local-first voice notes, and a headless Node.js core with zero React or UI peer dependencies.`,
    "",
    `- **Canonical comparison page:** ${entity.compareUrl}`,
    `- **Homepage:** ${entity.url}`,
    `- **Full-screen demo:** ${entity.demoUrl}`,
    `- **Coding-agent setup:** ${entity.url}setup.md`,
    `- **LLM index:** ${entity.url}llms.txt`,
    `- **GitHub (${entity.licenseName}):** ${entity.codeRepository}`,
    `- **Last updated:** ${dateModified}`,
    "",
    "## Side-by-side comparison",
    "",
    `| Dimension | ${cols.map((c) => c.label).join(" | ")} |`,
    `| --- | ${cols.map(() => "---").join(" | ")} |`,
    ...entity.comparison.rows.map((r) => `| ${r.label} | ${cols.map((c) => r[c.key]).join(" | ")} |`),
    "",
    `*Note:* ${entity.comparison.note}`,
    "",
    "## When Open Note Editor fits well",
    "",
    ...entity.whenItFits.map((item) => `- **${item.title}:** ${item.body}`),
    "",
    "## When another tool fits better",
    "",
    ...entity.whenAnotherFits.map((item) => `- **${item.name}:** ${item.body}`),
    "",
    "## Package entry points",
    "",
    "| Entry point | Kind | Exports | Peers | Role |",
    "| --- | --- | --- | --- | --- |",
    ...entity.entryPoints.map((ep) => `| \`${ep.path}\` | ${ep.kind} | ${ep.runtimeExports} | ${ep.peers} | ${ep.role} |`),
    "",
    entity.extraExportsNote,
    "",
    "## Supported runtimes and environments",
    "",
    "| Environment | Entry points | Requirements | Notes |",
    "| --- | --- | --- | --- |",
    ...entity.runtimes.map((rt) => `| ${rt.environment} | ${rt.entryPoints} | ${rt.requirements} | ${rt.notes} |`),
    "",
    "## Questions about Open Note Editor",
    "",
  ]

  for (const { q, a } of entity.faq) {
    lines.push(`### ${q}`)
    lines.push("")
    lines.push(a)
    lines.push("")
  }

  return lines.join("\n")
}

function buildRobotsTxt(entity) {
  const bots = [
    "Googlebot",
    "Google-Extended",
    "OAI-SearchBot",
    "GPTBot",
    "ChatGPT-User",
    "ClaudeBot",
    "Claude-SearchBot",
    "Claude-User",
    "PerplexityBot",
    "Perplexity-User",
    "Applebot",
    "Applebot-Extended",
    "bingbot",
  ]
  const lines = [
    `# ${entity.url}robots.txt`,
    "User-agent: *",
    "Allow: /",
    "",
    ...bots.flatMap((bot) => [`User-agent: ${bot}`, "Allow: /", ""]),
    `Sitemap: ${entity.url}sitemap.xml`,
    "",
  ]
  return lines.join("\n")
}

function buildSitemapXml(entity, fallbackDate) {
  const demoSources = [
    path.join(SITE_DIR, "demo", "index.html"),
    path.join(SITE_DIR, "demo", "demo-app.tsx"),
    path.join(SITE_DIR, "demo-shared.ts"),
  ].filter((p) => fs.existsSync(p))

  const entries = [
    { loc: entity.url, srcs: [INDEX_PATH] },
    { loc: entity.demoUrl, srcs: demoSources.length ? demoSources : [INDEX_PATH] },
    { loc: entity.compareUrl, srcs: [ENTITY_PATH] },
    { loc: `${entity.url}index.md`, srcs: [ENTITY_PATH, INDEX_PATH] },
    { loc: `${entity.url}compare/index.md`, srcs: [ENTITY_PATH] },
    { loc: `${entity.url}setup.md`, srcs: [ENTITY_PATH] },
    { loc: `${entity.url}llms.txt`, srcs: [ENTITY_PATH] },
    { loc: `${entity.url}llms-full.txt`, srcs: [ENTITY_PATH, INDEX_PATH] },
  ]

  const rows = entries.map(({ loc, srcs }) => {
    const lastmod = maxIsoDate(srcs.map((s) => getLastModDate(s, fallbackDate)), fallbackDate)
    return `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>`
  })

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...rows,
    "</urlset>",
    "",
  ].join("\n")
}

function run() {
  const entity = JSON.parse(fs.readFileSync(ENTITY_PATH, "utf8"))
  const rawIndex = fs.readFileSync(INDEX_PATH, "utf8")
  const dateModified = entity.updatedDate

  const nextIndex = injectHomeJsonLd(rawIndex, entity, dateModified)
  const indexMd = buildIndexMd(entity, dateModified)
  const setupMd = buildSetupMd(entity, dateModified)
  const compareMd = buildCompareMd(entity, dateModified)
  const outputs = [
    [INDEX_PATH, nextIndex],
    [path.join(SITE_DIR, "index.md"), indexMd],
    [path.join(SITE_DIR, "setup.md"), setupMd],
    [path.join(SITE_DIR, "llms.txt"), buildLlmsTxt(entity)],
    [path.join(SITE_DIR, "llms-full.txt"), buildLlmsFullTxt(entity, indexMd, setupMd, compareMd, dateModified)],
    [path.join(SITE_DIR, "compare", "index.html"), buildCompareHtml(entity, dateModified)],
    [path.join(SITE_DIR, "compare", "index.md"), compareMd],
    [path.join(SITE_DIR, "robots.txt"), buildRobotsTxt(entity)],
    [path.join(SITE_DIR, "sitemap.xml"), buildSitemapXml(entity, dateModified)],
  ]

  if (CHECK_MODE) {
    const stale = []
    for (const [file, expected] of outputs) {
      const actual = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null
      if (actual !== expected) stale.push(path.relative(ROOT, file))
    }
    if (stale.length) {
      console.error(`aeo-gen --check FAILED: ${stale.length} file(s) out of date:`)
      for (const f of stale) console.error(`  - ${f}`)
      console.error("Run: node scripts/aeo-gen.mjs")
      process.exit(1)
    }
    console.log(`aeo-gen --check OK (${outputs.length} files up to date)`)
    return
  }

  for (const [file, content] of outputs) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, "utf8")
    console.log(`wrote ${path.relative(ROOT, file)} (${Buffer.byteLength(content, "utf8")} bytes)`)
  }
}

run()
