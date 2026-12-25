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
    `Both the embedded playground on [${entity.url}#playground](${entity.url}#playground) and the full-screen editor at [${entity.demoUrl}](${entity.demoUrl}) run 100% client-side with ${c.demoSampleNotes} sample notes (Editorial essay, Product review, EN + 中文 sync, Voice mode sync) and ${c.voiceSampleTranscripts} bilingual voice transcript samples (EN + 中文 mixed, English product review, 中文项目复盘) in Stream or Instant playback.`,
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
  lines.push(`| Format transitions | ${c.canonicalTransitions} canonical (\`siri-wave\`, \`gemini\`, \`blueprint\`) + ${c.legacyTransitionAliases} aliases (\`siri\`, \`waves\`); 160 ms reduced motion |`)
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
  lines.push("- Bundled landing-page web fonts Inter and Instrument Sans are licensed under SIL OFL 1.1. Custom editor icon geometry follows Lucide under the ISC License. Fast-justify includes a subset of TeX US-English Liang hyphenation patterns.")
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
    `- **Transitions:** ${c.canonicalTransitions} canonical pure-TS content-only engines (\`siri-wave\` 980/680 ms, \`gemini\` 920/640 ms, \`blueprint\` 900/640 ms; 160 ms reduced motion) plus \`siri\` and \`waves\` aliases.`,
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
<html lang="en" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(desc)}">
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">
  <meta name="color-scheme" content="dark">
  <meta name="theme-color" content="#000000">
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
  <link rel="preload" href="../fonts/InstrumentSans-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="../fonts/InterVariable-latin.woff2" as="font" type="font/woff2" crossorigin>
  <script type="application/ld+json">
${safeJson}
  </script>
  <style>
    @font-face {
      font-family: "Instrument Sans";
      src: url("../fonts/InstrumentSans-latin.woff2") format("woff2");
      font-weight: 400 700;
      font-style: normal;
      font-display: swap;
    }
    @font-face {
      font-family: "Inter";
      src: url("../fonts/InterVariable-latin.woff2") format("woff2");
      font-weight: 100 900;
      font-style: normal;
      font-display: swap;
    }
    :root {
      color-scheme: dark;
      --bg: #000000;
      --surface: #0a0a0a;
      --surface-2: #141414;
      --text: #fafafa;
      --text-2: #a1a1aa;
      --text-3: #8a8a93;
      --accent: #60a5fa;
      --accent-text: #8ab4f8;
      --accent-fill: #1d4ed8;
      --accent-on: #ffffff;
      --line: rgb(255 255 255 / 0.09);
      --line-strong: rgb(255 255 255 / 0.16);
      --btn-ink: #0b0b0b;
      --btn-fill-hover: #ffffff;
      --nav-frost: rgb(0 0 0 / 0.78);
      --font: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      --display: "Instrument Sans", var(--font);
      --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
      --wrap: 1120px;
      --wrap-wide: 1240px;
      --gutter: clamp(16px, 4vw, 40px);
      --radius-control: 10px;
      --radius-table: 14px;
      --radius-frame: 20px;
      --ease-hover: cubic-bezier(0.4, 0, 0.2, 1);
    }
    @media (prefers-contrast: more) {
      :root {
        --text-2: var(--text);
        --text-3: var(--text);
        --line: rgb(255 255 255 / 0.34);
        --line-strong: rgb(255 255 255 / 0.56);
        --nav-frost: rgb(0 0 0 / 0.96);
      }
    }
    @media (prefers-reduced-transparency: reduce) {
      :root { --nav-frost: var(--bg); }
    }
    *, *::before, *::after { box-sizing: border-box; }
    html {
      background: var(--bg);
      color: var(--text);
      font-family: var(--font);
      font-size: 16px;
      line-height: 1.625;
      font-feature-settings: "cv11", "ss01";
      -webkit-text-size-adjust: 100%;
      -webkit-tap-highlight-color: transparent;
      -webkit-font-smoothing: antialiased;
      scroll-behavior: smooth;
      scroll-padding-block-start: 80px;
    }
    @media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } }
    body { margin: 0; width: 100%; background: var(--bg); color: var(--text); overflow-x: clip; }
    main:focus { outline: none; }
    a {
      color: var(--text);
      text-decoration-color: rgb(255 255 255 / 0.32);
      text-underline-offset: 3px;
      text-decoration-thickness: 1px;
      transition: color 150ms var(--ease-hover), text-decoration-color 150ms var(--ease-hover);
    }
    @media (hover: hover) and (pointer: fine) {
      a:hover { text-decoration-color: currentColor; }
    }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 6px; }
    .skip-link {
      position: fixed;
      top: -120px;
      left: 16px;
      z-index: 120;
      padding: 10px 16px;
      border-radius: var(--radius-control);
      background: var(--text);
      color: var(--btn-ink);
      font-size: 0.875rem;
      font-weight: 600;
      text-decoration: none;
    }
    .skip-link:focus { top: 14px; }
    .wrap {
      width: 100%;
      max-width: calc(var(--wrap-wide) + 2 * var(--gutter));
      margin-inline: auto;
      padding-inline: var(--gutter);
    }
    .site-nav {
      position: sticky;
      top: 0;
      z-index: 40;
      background: var(--nav-frost);
      -webkit-backdrop-filter: blur(18px) saturate(1.6);
      backdrop-filter: blur(18px) saturate(1.6);
      border-bottom: 1px solid var(--line);
    }
    .nav-inner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px 24px;
      min-height: 64px;
      padding-block: 10px;
      flex-wrap: wrap;
    }
    .brand-group { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 32px;
      text-decoration: none;
      font: 600 0.9375rem/1 var(--display);
      letter-spacing: -0.02em;
      color: var(--text);
      white-space: nowrap;
    }
    .crumb-sep { color: var(--text-3); font-family: var(--mono); font-size: 0.8125rem; }
    .crumb-cur { color: var(--text-2); font-size: 0.875rem; white-space: nowrap; }
    .nav-links { display: flex; align-items: center; gap: 10px 18px; flex-wrap: wrap; }
    .nav-links a:not(.btn) {
      text-decoration: none;
      color: var(--text-2);
      font-size: 0.875rem;
      white-space: nowrap;
      min-height: 32px;
      display: inline-flex;
      align-items: center;
    }
    @media (hover: hover) and (pointer: fine) {
      .nav-links a:not(.btn):hover { color: var(--text); }
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 44px;
      padding: 0 18px;
      border: 1px solid transparent;
      border-radius: var(--radius-control);
      font: 500 0.9375rem/1 var(--font);
      letter-spacing: -0.01em;
      text-decoration: none;
      white-space: nowrap;
      touch-action: manipulation;
      transition: background-color 150ms var(--ease-hover), border-color 150ms var(--ease-hover), color 150ms var(--ease-hover);
    }
    .btn-sm { min-height: 36px; padding: 0 14px; font-size: 0.875rem; }
    .btn-primary { background: var(--text); color: var(--btn-ink); }
    .btn-secondary {
      background: rgb(255 255 255 / 0.03);
      color: var(--text);
      border-color: var(--line-strong);
    }
    @media (hover: hover) and (pointer: fine) {
      .btn-primary:hover { background: var(--btn-fill-hover); text-decoration: none; }
      .btn-secondary:hover { background: rgb(255 255 255 / 0.07); text-decoration: none; }
    }
    .band { width: 100%; padding-block: clamp(48px, 6.5vw, 88px); border-bottom: 1px solid var(--line); }
    .band-0 { background: var(--bg); }
    .band-1 { background: var(--surface); }
    .hero { padding-block: clamp(48px, 6.5vw, 84px) clamp(36px, 4.5vw, 60px); }
    h1 {
      margin: 0 0 18px;
      font: 500 clamp(2rem, 4.6vw, 3.375rem)/1.12 var(--display);
      letter-spacing: -0.035em;
      color: var(--text);
      text-wrap: balance;
      max-width: 24ch;
    }
    .lead {
      margin: 0 0 26px;
      font-size: clamp(1rem, 1.3vw, 1.125rem);
      line-height: 1.62;
      color: var(--text-2);
      max-width: 72ch;
      text-wrap: pretty;
    }
    .hero-actions { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 24px; }
    .meta-strip {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px 20px;
      padding-top: 18px;
      border-top: 1px solid var(--line);
      font-size: 0.875rem;
      color: var(--text-3);
    }
    .meta-strip a { color: var(--accent-text); min-height: 32px; display: inline-flex; align-items: center; }
    @media (hover: hover) and (pointer: fine) {
      .meta-strip a:hover { color: var(--text); }
    }
    .section-head { margin-bottom: 28px; }
    h2 {
      margin: 0 0 10px;
      font: 500 clamp(1.625rem, 3vw, 2.375rem)/1.14 var(--display);
      letter-spacing: -0.03em;
      color: var(--text);
      text-wrap: balance;
    }
    .section-summary {
      margin: 0;
      font-size: 0.96875rem;
      line-height: 1.6;
      color: var(--text-2);
      max-width: 72ch;
      text-wrap: pretty;
    }
    h3 {
      margin: 0 0 8px;
      font: 600 1.0625rem/1.32 var(--display);
      letter-spacing: -0.015em;
      color: var(--text);
    }
    .scroll-hint { display: none; margin: 0 0 10px; font-family: var(--mono); font-size: 0.8125rem; color: var(--text-3); }
    @media (max-width: 1180px) { .scroll-hint { display: block; } }
    .table-scroll {
      width: 100%;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      border: 1px solid var(--line-strong);
      border-radius: var(--radius-table);
      background: var(--bg);
    }
    table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      text-align: left;
      font-size: 0.875rem;
      line-height: 1.5;
    }
    caption {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }
    .compare-table { min-width: 1040px; font-size: 0.84375rem; line-height: 1.48; }
    .support-table { min-width: 740px; }
    .entry-table { min-width: 860px; }
    thead th {
      padding: 14px;
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--text);
      border-bottom: 1px solid var(--line-strong);
      vertical-align: bottom;
    }
    tbody th, tbody td {
      padding: 13px 14px;
      vertical-align: top;
      border-bottom: 1px solid var(--line);
    }
    tbody tr:last-child th, tbody tr:last-child td { border-bottom: 0; }
    tbody th { font-weight: 500; color: var(--text); width: 172px; }
    .entry-table tbody th { width: 320px; }
    tbody td { color: var(--text-2); }
    .num { font-variant-numeric: tabular-nums; white-space: nowrap; color: var(--text); }
    .compare-table thead th:first-child,
    .compare-table tbody th,
    .support-table thead th:first-child,
    .support-table tbody th {
      position: sticky;
      left: 0;
      z-index: 2;
      background: var(--bg);
      border-right: 1px solid var(--line);
    }
    .compare-table .col-featured {
      position: relative;
      z-index: 1;
      background: var(--surface-2);
      color: var(--text);
      border-left: 1px solid var(--line-strong);
      border-right: 1px solid var(--line-strong);
    }
    .compare-table thead .col-featured { box-shadow: inset 0 2px 0 0 var(--accent); }
    .featured-tag { display: inline-flex; align-items: center; gap: 7px; color: var(--accent-text); }
    .featured-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); flex: none; }
    .table-note {
      margin: 16px 0 0;
      font-size: 0.875rem;
      line-height: 1.55;
      color: var(--text-3);
      max-width: 84ch;
    }
    code {
      font-family: var(--mono);
      font-size: 0.86em;
      color: var(--text);
      word-break: break-word;
    }
    .fit-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      border: 1px solid var(--line-strong);
      border-radius: var(--radius-frame);
      overflow: hidden;
      background: rgb(255 255 255 / 0.02);
    }
    .fit-cell { padding: 24px 26px; border-bottom: 1px solid var(--line); }
    .fit-cell:nth-child(odd) { border-right: 1px solid var(--line); }
    .fit-cell:nth-last-child(-n+2) { border-bottom: 0; }
    .fit-cell.span-2 { grid-column: 1 / -1; border-right: 0; border-bottom: 0; }
    .fit-cell p { margin: 0; font-size: 0.9375rem; line-height: 1.6; color: var(--text-2); text-wrap: pretty; }
    @media (max-width: 760px) {
      .fit-grid { grid-template-columns: minmax(0, 1fr); }
      .fit-cell:nth-child(odd) { border-right: 0; }
      .fit-cell:nth-last-child(-n+2) { border-bottom: 1px solid var(--line); }
      .fit-cell:last-child { border-bottom: 0; }
      .fit-cell.span-2 { grid-column: auto; }
      .compare-table tbody th, .support-table tbody th { width: 132px; }
      .entry-table tbody th { width: 196px; }
      .nav-inner { flex-wrap: nowrap; }
      .nav-links a:not(.btn) { display: none; }
    }
    .alt-heading { margin-top: 44px; margin-bottom: 18px; }
    .alt-list {
      border: 1px solid var(--line-strong);
      border-radius: var(--radius-frame);
      overflow: hidden;
      background: rgb(255 255 255 / 0.02);
    }
    .alt-row {
      display: grid;
      grid-template-columns: minmax(190px, 260px) minmax(0, 1fr);
      gap: 8px 24px;
      padding: 20px 26px;
      border-bottom: 1px solid var(--line);
    }
    .alt-row:last-child { border-bottom: 0; }
    .alt-name { margin: 0; font: 600 0.96875rem/1.4 var(--display); color: var(--text); }
    .alt-body { margin: 0; font-size: 0.9375rem; line-height: 1.6; color: var(--text-2); text-wrap: pretty; }
    @media (max-width: 680px) {
      .alt-row { grid-template-columns: minmax(0, 1fr); padding: 18px 20px; }
      .nav-links { gap: 8px 14px; }
    }
    @media (max-width: 520px) {
      .crumb-sep, .crumb-cur { display: none; }
      .nav-inner { gap: 10px 12px; }
    }
    .sub-heading { margin: 36px 0 14px; font-size: 1.125rem; }
    .qa-list { border-top: 1px solid var(--line-strong); }
    .qa-item { padding-block: 22px; border-bottom: 1px solid var(--line); }
    .qa-item h3 { margin: 0 0 10px; font-size: 1.125rem; font-weight: 500; }
    .qa-a { margin: 0; font-size: 0.96875rem; line-height: 1.65; color: var(--text-2); max-width: 78ch; text-wrap: pretty; }
    .site-footer { background: var(--bg); padding-block: clamp(40px, 5vw, 64px); }
    .footer-row {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 16px 28px;
      padding-bottom: 24px;
      border-bottom: 1px solid var(--line);
    }
    .footer-links {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-wrap: wrap;
      gap: 8px 22px;
      font-size: 0.875rem;
    }
    .footer-links a { color: var(--text-2); text-decoration: none; min-height: 32px; display: inline-flex; align-items: center; }
    @media (hover: hover) and (pointer: fine) {
      .footer-links a:hover { color: var(--text); text-decoration: underline; }
    }
    .footer-meta {
      margin-top: 20px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 8px 18px;
      font-size: 0.84375rem;
      color: var(--text-3);
    }
  </style>
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>

  <header class="site-nav">
    <div class="wrap nav-inner">
      <div class="brand-group">
        <a class="brand" href="../"><img src="../favicon.svg" width="24" height="24" alt="">Open Note Editor</a>
        <span class="crumb-sep" aria-hidden="true">/</span>
        <span class="crumb-cur">Compare</span>
      </div>
      <nav class="nav-links" aria-label="Comparison sections">
        <a href="#comparison">Matrix</a>
        <a href="#fit">When it fits</a>
        <a href="#entrypoints">Entry points</a>
        <a href="#faq">FAQ</a>
        <a href="../setup.md">Setup guide</a>
        <a class="btn btn-primary btn-sm" href="../demo/">Try the demo</a>
      </nav>
    </div>
  </header>

  <main id="main" tabindex="-1">
    <section class="band band-0 hero" aria-labelledby="page-title">
      <div class="wrap">
        <h1 id="page-title">Compare Open Note Editor with other React block editors</h1>
        <p class="lead">Open Note Editor by Haoyang (Phil) Li is an open-source React 19 block editor built on BlockNote and ProseMirror. It adds exact-text-preserving AI formatting, three content-only format transitions, bilingual Fast-justify typography, local-first voice notes, and a headless Node.js core with zero React or UI peer dependencies.</p>
        <div class="hero-actions">
          <a class="btn btn-primary" href="../#playground">Try the editor</a>
          <a class="btn btn-secondary" href="../demo/">Full-screen demo</a>
          <a class="btn btn-secondary" href="../setup.md">Setup for agents</a>
          <a class="btn btn-secondary" href="${escapeHtml(entity.codeRepository)}" target="_blank" rel="noopener">GitHub</a>
        </div>
        <div class="meta-strip">
          <span>Updated <time datetime="${escapeHtml(dateModified)}">${escapeHtml(longDate)}</time></span>
          <span>v${escapeHtml(entity.softwareVersion)} · MIT repo (BlockNote deps MPL-2.0) · ${c.jsTestCases} JS tests</span>
          <a href="./index.md">Read as Markdown</a>
          <a href="../llms.txt">llms.txt</a>
        </div>
      </div>
    </section>

    <section class="band band-1" id="comparison" aria-labelledby="h-comparison">
      <div class="wrap">
        <div class="section-head">
          <h2 id="h-comparison">How Open Note Editor compares side by side</h2>
          <p class="section-summary">Compare document model, styling surface, exact-text AI validation, headless agent support, transitions, bilingual typography, voice capture, collaboration, distribution, and licensing.</p>
        </div>
        <p class="scroll-hint" aria-hidden="true">Scroll horizontally to view all columns</p>
        <div class="table-scroll" tabindex="0" role="region" aria-label="Block editor comparison table">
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
      </div>
    </section>

    <section class="band band-0" id="fit" aria-labelledby="h-fit">
      <div class="wrap">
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
      </div>
    </section>

    <section class="band band-1" id="entrypoints" aria-labelledby="h-entrypoints">
      <div class="wrap">
        <div class="section-head">
          <h2 id="h-entrypoints">Package entry points and supported runtimes</h2>
          <p class="section-summary">Import only the layer your app requires. The standalone root entry pairs with Open Design System and Open Icon Library; <code>./react</code> and <code>./core</code> work without either peer.</p>
        </div>

        <h3 class="sub-heading">JavaScript and TypeScript entry points</h3>
        <div class="table-scroll" tabindex="0" role="region" aria-label="Package entry points table">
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
        <div class="table-scroll" tabindex="0" role="region" aria-label="Supported runtimes table">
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
      </div>
    </section>

    <section class="band band-0" id="faq" aria-labelledby="h-faq">
      <div class="wrap">
        <div class="section-head">
          <h2 id="h-faq">Questions about Open Note Editor</h2>
          <p class="section-summary">Direct answers about exact-text AI formatting, installation, entry points, voice mode, transitions, licensing, and contributing.</p>
        </div>
        <div class="qa-list">
${faqHtml}
        </div>
      </div>
    </section>
  </main>

  <footer class="site-footer">
    <div class="wrap">
      <div class="footer-row">
        <a class="brand" href="../"><img src="../favicon.svg" width="24" height="24" alt="">Open Note Editor</a>
        <ul class="footer-links">
          <li><a href="../">Home</a></li>
          <li><a href="../#playground">Live playground</a></li>
          <li><a href="../demo/">Full-screen demo</a></li>
          <li><a href="../setup.md">Setup for agents</a></li>
          <li><a href="./index.md">Compare as Markdown</a></li>
          <li><a href="../llms.txt">llms.txt</a></li>
          <li><a href="${escapeHtml(entity.codeRepository)}" target="_blank" rel="noopener">GitHub</a></li>
          <li><a href="${escapeHtml(entity.codeRepository)}/blob/main/INTEGRATION.md" target="_blank" rel="noopener">Integration guide</a></li>
        </ul>
      </div>
      <div class="footer-meta">
        <span>Open Note Editor by <a href="${escapeHtml(entity.owner.url)}" target="_blank" rel="noopener">${escapeHtml(entity.owner.name)}</a> (${escapeHtml(entity.owner.alternateName)}) · MIT License (BlockNote deps MPL-2.0) · ${c.jsTestCases} JS tests</span>
        <span>Updated <time datetime="${escapeHtml(dateModified)}">${escapeHtml(longDate)}</time></span>
      </div>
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
    `> Open Note Editor by [${entity.owner.name}](${entity.owner.url}) (Haoyang (Phil) Li, \`${entity.owner.handle}\`) is an open-source React 19 block editor built on BlockNote and ProseMirror. It adds exact-text-preserving AI formatting, three content-only format transitions, bilingual Fast-justify typography, local-first voice notes, and a headless Node.js core with zero React or UI peer dependencies.`,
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
