#!/usr/bin/env node
/**
 * Zero-dependency SEO, AEO & metadata auditor for Open Note Editor.
 *
 * Audits site/index.html, site/compare/index.html, site/robots.txt,
 * site/sitemap.xml, site/llms.txt, site/index.md, site/compare/index.md,
 * site/setup.md, README.md install pin consistency, and optional .site/ output.
 *
 * Usage:
 *   node scripts/aeo-audit.mjs
 *   node scripts/aeo-audit.mjs --base-url http://127.0.0.1:4321
 */

import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
const SITE_DIR = path.join(ROOT, "site")
const BUILT_DIR = path.join(ROOT, ".site")
const ENTITY = JSON.parse(fs.readFileSync(path.join(HERE, "entity.json"), "utf8"))
const SITE_ORIGIN = ENTITY.url.replace(/\/+$/, "") + "/"

// Private repo names, internal codenames, and unreleased model names are matched by
// truncated SHA-256 so neither raw terms nor fragments appear in this public repo.
const BANNED_TERM_HASHES = new Set(["095b029eb35a9758", "0c29ce55e79def04", "0facb269d0e1d402", "137e2a55f90ba98a", "13d8e677e4660d13", "2a951c108b19c284", "2d295bc880cee85b", "41418a61d982be10", "50cc321fc84a3266", "5609d8ee246803bf", "693b286515bd1dd0", "7287afc74731c5aa", "9918f0455cefecd7", "a87019a8f194cdb9", "b77e09445a1212b7", "c99ecf72ed1f1ac7", "ce60c1041aa07a78", "e1e487c249d6054d"])
function findBannedTerms(text) {
  const h = (t) => crypto.createHash("sha256").update(t).digest("hex").slice(0, 16)
  const hitSet = new Set()
  const checkHash = (t) => { const d = h(t); if (BANNED_TERM_HASHES.has(d)) hitSet.add(d) }
  const raw = String(text).toLowerCase().match(/[a-z0-9]+(?:[.-][a-z0-9]+)*/g) || []
  for (let i = 0; i < raw.length; i += 1) {
    checkHash(raw[i])
    if (i + 1 < raw.length) checkHash(`${raw[i]} ${raw[i + 1]}`)
    const sub = raw[i].match(/[a-z0-9]+|[.-]/g) || []
    for (let j = 0; j < sub.length; j += 2) {
      let acc = sub[j]
      checkHash(acc)
      for (let k = j + 2; k < sub.length && k <= j + 6; k += 2) {
        acc += sub[k - 1] + sub[k]
        checkHash(acc)
      }
    }
  }
  return [...hitSet]
}

const FORBIDDEN_PATTERNS = [
  /\/(?:home|Users)\/[A-Za-z0-9_.-]+/,
  /\/google\/src\//,
  /\bhttps?:\/\/go\/[A-Za-z0-9_-]+/i,
  /under a second on the M5/i,
  /16 returning customers/i,
]

const FABRICATED_JSONLD_KEYS = new Set([
  "aggregateRating",
  "review",
  "ratingValue",
  "reviewCount",
  "downloadCount",
])

const REQUIRED_BOTS = [
  "*",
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

const args = process.argv.slice(2)
const baseUrlIdx = args.indexOf("--base-url")
const BASE_URL = baseUrlIdx >= 0 ? args[baseUrlIdx + 1]?.replace(/\/+$/, "") : null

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
  rarr: "\u2192",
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

const flat = (s) => String(s || "").replace(/\s+/g, " ").trim()
const stripTags = (html) => flat(
  decodeEntities(
    String(html || "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<svg\b[\s\S]*?<\/svg>/gi, "")
      .replace(/<[^>]+>/g, " ")
  )
)
const existsFile = (p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false
const isExternal = (ref) => /^[a-z][a-z\d+.-]*:/i.test(ref) || ref.startsWith("//")

let passed = 0
let failed = 0
const failures = []

function check(label, ok, detail = "") {
  if (ok) {
    passed += 1
    console.log(`PASS  ${label}${detail ? ` (${detail})` : ""}`)
  } else {
    failed += 1
    failures.push(`${label}${detail ? ` (${detail})` : ""}`)
    console.log(`FAIL  ${label}${detail ? ` (${detail})` : ""}`)
  }
}

function parseAttr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
  const m = tag.match(re)
  return m ? decodeEntities(m[1] ?? m[2] ?? "") : null
}

function extractTags(html, name) {
  return html.match(new RegExp(`<${name}\\b[^>]*>`, "gi")) || []
}

function extractMetaValues(html, attrName, attrVal) {
  const target = attrVal.toLowerCase()
  const out = []
  for (const tag of extractTags(html, "meta")) {
    if ((parseAttr(tag, attrName) || "").toLowerCase() === target) {
      const content = parseAttr(tag, "content")
      if (content !== null) out.push(flat(content))
    }
  }
  return out
}

function extractLinksByRel(html, relName) {
  const target = relName.toLowerCase()
  const out = []
  for (const tag of extractTags(html, "link")) {
    const rels = (parseAttr(tag, "rel") || "").toLowerCase().split(/\s+/).filter(Boolean)
    if (rels.includes(target)) {
      out.push({
        href: parseAttr(tag, "href") || "",
        type: parseAttr(tag, "type") || "",
        title: parseAttr(tag, "title") || "",
      })
    }
  }
  return out
}

function extractJsonLdBlocks(html) {
  const blocks = []
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    blocks.push(m[1].trim())
  }
  return blocks
}

function findFabricatedKeys(node, hits = []) {
  if (!node || typeof node !== "object") return hits
  if (Array.isArray(node)) {
    for (const item of node) findFabricatedKeys(item, hits)
    return hits
  }
  for (const [k, v] of Object.entries(node)) {
    if (FABRICATED_JSONLD_KEYS.has(k)) hits.push(k)
    findFabricatedKeys(v, hits)
  }
  return hits
}

function resolveLocalRef(ref, fromFile) {
  ref = ref.trim()
  if (!ref || isExternal(ref)) return null
  const hashIdx = ref.indexOf("#")
  const fragment = hashIdx >= 0 ? ref.slice(hashIdx + 1) : ""
  const pathPart = (hashIdx >= 0 ? ref.slice(0, hashIdx) : ref).split("?")[0]
  if (!pathPart) return { file: fromFile, fragment }
  let file = pathPart.startsWith("/") ? path.join(SITE_DIR, pathPart) : path.resolve(path.dirname(fromFile), pathPart)
  if (fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) file = path.join(file, "index.html")
  return { file, fragment }
}

function collectIds(html) {
  const ids = new Set()
  for (const m of html.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    ids.add(decodeEntities(m[1] ?? m[2] ?? ""))
  }
  return ids
}

function auditHtmlPage({ relPath, expectedCanonical, expectFaqPage, expectedGraphTypes, minTables = 0, checkInlineCssHex = false }) {
  console.log(`\n[site/${relPath}]`)
  const absPath = path.join(SITE_DIR, relPath)
  if (!existsFile(absPath)) {
    check(`site/${relPath} exists`, false, "file missing")
    return
  }
  const html = fs.readFileSync(absPath, "utf8")
  const noScripts = html.replace(/<script\b[\s\S]*?<\/script>/gi, "")
  const ids = collectIds(noScripts)

  const titles = [...html.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)].map((m) => flat(decodeEntities(m[1])))
  const descs = extractMetaValues(html, "name", "description")
  check(
    "single <title> (30-80 chars, distinct from description)",
    titles.length === 1 && titles[0].length >= 30 && titles[0].length <= 80 && titles[0] !== (descs[0] || ""),
    titles[0] ? `${titles[0].length} chars` : "missing"
  )
  check(
    "single <meta name=description> (70-180 chars)",
    descs.length === 1 && descs[0].length >= 70 && descs[0].length <= 180,
    descs[0] ? `${descs[0].length} chars` : "missing"
  )

  const robots = extractMetaValues(html, "name", "robots")
  check(
    "single <meta name=robots> allowing index, follow",
    robots.length === 1 && /\bindex\b/i.test(robots[0]) && /\bfollow\b/i.test(robots[0]) && !/\bnoindex\b/i.test(robots[0]),
    robots[0] || "missing"
  )

  const colorSchemes = extractMetaValues(html, "name", "color-scheme")
  const themeColors = extractMetaValues(html, "name", "theme-color")
  check(
    "color-scheme and theme-color present",
    colorSchemes.length === 1 && themeColors.length >= 1,
    `color-scheme=${colorSchemes[0] || "none"}, theme-color=${themeColors.join(",") || "none"}`
  )

  const canonicals = extractLinksByRel(html, "canonical")
  check(
    "single canonical matching expected HTTPS URL",
    canonicals.length === 1 && canonicals[0].href === expectedCanonical,
    canonicals[0]?.href || "missing"
  )

  const ogUrls = extractMetaValues(html, "property", "og:url")
  check("og:url matches canonical", ogUrls.length === 1 && ogUrls[0] === expectedCanonical, ogUrls[0] || "missing")

  const ogImages = extractMetaValues(html, "property", "og:image")
  const twImages = extractMetaValues(html, "name", "twitter:image")
  const ogImgLocal = ogImages[0]?.startsWith(SITE_ORIGIN) ? path.join(SITE_DIR, ogImages[0].slice(SITE_ORIGIN.length)) : null
  check(
    "absolute HTTPS og:image and twitter:image exist locally",
    ogImages.length === 1 &&
      twImages.length === 1 &&
      /^https:\/\//.test(ogImages[0]) &&
      ogImages[0] === twImages[0] &&
      Boolean(ogImgLocal && existsFile(ogImgLocal)),
    ogImages[0] || "missing"
  )

  const ogType = extractMetaValues(html, "property", "og:type")
  const ogSite = extractMetaValues(html, "property", "og:site_name")
  const ogTitle = extractMetaValues(html, "property", "og:title")
  const ogDesc = extractMetaValues(html, "property", "og:description")
  const twCard = extractMetaValues(html, "name", "twitter:card")
  const twTitle = extractMetaValues(html, "name", "twitter:title")
  const twDesc = extractMetaValues(html, "name", "twitter:description")
  check(
    "complete OG and Twitter card tags",
    ogType.length === 1 &&
      ogSite.length === 1 &&
      ogTitle.length === 1 &&
      ogDesc.length === 1 &&
      twCard[0] === "summary_large_image" &&
      twTitle.length === 1 &&
      twDesc.length === 1
  )

  const alternates = extractLinksByRel(html, "alternate")
  const mdAlt = alternates.find((a) => a.type === "text/markdown")
  const txtAlt = alternates.find((a) => a.type === "text/plain")
  const altBroken = alternates
    .map((a) => ({ a, res: resolveLocalRef(a.href, absPath) }))
    .filter(({ res }) => res && !existsFile(res.file))
  check(
    "alternate Markdown and llms.txt links resolve",
    Boolean(mdAlt && txtAlt && altBroken.length === 0),
    alternates.map((a) => `${a.type}:${a.href}`).join(", ")
  )

  const blocks = extractJsonLdBlocks(html)
  let parsed = null
  let parseErr = ""
  if (blocks.length === 1) {
    try {
      parsed = JSON.parse(blocks[0])
    } catch (err) {
      parseErr = err.message
    }
  }
  check(
    "single valid JSON-LD @graph block",
    blocks.length === 1 && parsed && parsed["@context"] === "https://schema.org" && Array.isArray(parsed["@graph"]),
    parseErr || `${parsed?.["@graph"]?.length ?? 0} nodes`
  )

  if (parsed?.["@graph"]) {
    const types = new Set(parsed["@graph"].map((n) => n["@type"]))
    const missingTypes = expectedGraphTypes.filter((t) => !types.has(t))
    check(
      "expected JSON-LD @graph types present",
      missingTypes.length === 0,
      missingTypes.length ? `missing: ${missingTypes.join(", ")}` : [...types].join(", ")
    )

    if (!expectFaqPage) {
      check("no hidden FAQPage JSON-LD on homepage", !types.has("FAQPage"), types.has("FAQPage") ? "unexpected FAQPage" : "ok")
    } else {
      const faqNode = parsed["@graph"].find((n) => n["@type"] === "FAQPage")
      const domPairs = []
      for (const m of html.matchAll(/<article\b[^>]*class="[^"]*\bqa-item\b[^"]*"[^>]*>([\s\S]*?)<\/article>/gi)) {
        const qm = m[1].match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)
        const am = m[1].match(/<p\b[^>]*class="[^"]*\bqa-a\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i)
        if (qm && am) domPairs.push({ q: stripTags(qm[1]), a: stripTags(am[1]) })
      }
      const schemaPairs = (faqNode?.mainEntity || []).map((item) => ({
        q: flat(item.name),
        a: flat(item.acceptedAnswer?.text),
      }))
      const exactMatch =
        domPairs.length >= 10 &&
        domPairs.length === schemaPairs.length &&
        domPairs.every((p, i) => p.q === schemaPairs[i].q && p.a === schemaPairs[i].a)
      check("FAQPage JSON-LD matches visible DOM Q&As 1:1 (>= 10)", exactMatch, `DOM=${domPairs.length}, JSON-LD=${schemaPairs.length}`)
    }

    const fabricated = findFabricatedKeys(parsed)
    check("zero fabricated rating/review/download keys in JSON-LD", fabricated.length === 0, fabricated.join(", "))

    const personNode = parsed["@graph"].find((n) => n["@type"] === "Person")
    check(
      "Person author metadata complete",
      Boolean(
        personNode &&
          personNode.name === "Phil Li" &&
          personNode.alternateName === "Haoyang Li" &&
          personNode.url === "https://www.haoyangli.com" &&
          Array.isArray(personNode.sameAs) &&
          personNode.sameAs.includes("https://github.com/phil8-li") &&
          personNode.sameAs.includes("https://www.linkedin.com/in/haoyang-li/")
      )
    )

    const sourceNode = parsed["@graph"].find((n) => n["@type"] === "SoftwareSourceCode")
    check(
      "SoftwareSourceCode metadata complete",
      Boolean(
        sourceNode &&
          sourceNode.codeRepository === ENTITY.codeRepository &&
          sourceNode.license === ENTITY.license &&
          sourceNode.version === ENTITY.softwareVersion &&
          !("softwareVersion" in sourceNode) &&
          Array.isArray(sourceNode.programmingLanguage) &&
          sourceNode.programmingLanguage.length >= 2
      )
    )

    const appNode = parsed["@graph"].find((n) => n["@type"] === "SoftwareApplication")
    check(
      "SoftwareApplication metadata complete",
      Boolean(
        appNode &&
          appNode.name === ENTITY.name &&
          appNode.alternateName === ENTITY.packageName &&
          appNode.softwareVersion === ENTITY.softwareVersion &&
          appNode.isAccessibleForFree === true &&
          appNode.license === ENTITY.license &&
          appNode.codeRepository === ENTITY.codeRepository &&
          appNode.dateModified
      )
    )
  }

  if (minTables > 0) {
    const tables = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map((m) => m[1])
    const allSemantic = tables.every(
      (t) =>
        /<caption\b[\s\S]*?<\/caption>/i.test(t) &&
        /<thead\b/i.test(t) &&
        /<th\b[^>]*scope="col"/i.test(t) &&
        /<th\b[^>]*scope="row"/i.test(t)
    )
    check(`semantic <table> with <caption>, <thead>, col/row <th> (>= ${minTables})`, tables.length >= minTables && allSemantic, `${tables.length} table(s)`)
  }

  if (checkInlineCssHex) {
    const style = (html.match(/<style\b[^>]*>([\s\S]*?)<\/style>/i) || [])[1] || ""
    const withoutRoot = style.replace(/:root\s*\{[\s\S]*?\}/, "").replace(/\/\*[\s\S]*?\*\//g, "")
    const rawHex = [...withoutRoot.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0])
    check("zero raw hex outside :root and zero 100vw", rawHex.length === 0 && !/\b100vw\b/.test(style), rawHex.length ? rawHex.join(", ") : "clean")
  }

  const mainHtml = relPath === "compare/index.html"
    ? (html.match(/<p\b[^>]*class="[^"]*\blead\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || ""
    : (html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) || [])[1] || ""
  const first60 = stripTags(mainHtml).split(/\s+/).filter(Boolean).slice(0, 60).join(" ")
  const hasEntity =
    /\bOpen Note Editor\b/.test(first60) &&
    /Haoyang \(Phil\) Li/.test(first60) &&
    /\bopen-source\b/i.test(first60) &&
    /\b(?:block editor|block notes)\b/i.test(first60)
  check("first-60-words entity definition (name + owner + open-source + category)", hasEntity, `${first60.split(/\s+/).length} words scanned`)

  if (relPath === "index.html") {
    const footerHtml = (html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i) || [])[1] || ""
    const footerHrefs = extractTags(footerHtml, "a").map((t) => parseAttr(t, "href") || "").filter(Boolean)
    const hasRequired = ["./compare/", "./setup.md", "./llms.txt", "./index.md"].every((h) => footerHrefs.includes(h))
    check("footer has >= 6 crawlable links incl. compare, setup.md, llms.txt, index.md", footerHrefs.length >= 6 && hasRequired, `${footerHrefs.length} links`)
  }

  const brokenLinks = []
  for (const tag of [...extractTags(noScripts, "a"), ...extractTags(noScripts, "link"), ...extractTags(noScripts, "img")]) {
    const attr = parseAttr(tag, "href") ?? parseAttr(tag, "src")
    if (!attr) continue
    const res = resolveLocalRef(attr, absPath)
    if (!res) continue
    if (!existsFile(res.file)) brokenLinks.push(`${attr} -> missing ${path.relative(ROOT, res.file)}`)
    else if (res.fragment && res.file === absPath && !ids.has(res.fragment)) brokenLinks.push(`${attr} -> missing #${res.fragment}`)
  }
  check("all local links and assets resolve", brokenLinks.length === 0, brokenLinks.slice(0, 5).join("; "))
}

function auditGeneratedTextArtifacts() {
  console.log("\n[robots.txt, sitemap.xml, llms.txt, Markdown mirrors]")
  const robotsPath = path.join(SITE_DIR, "robots.txt")
  const robots = existsFile(robotsPath) ? fs.readFileSync(robotsPath, "utf8") : ""
  const missingBots = REQUIRED_BOTS.filter((bot) => {
    const escaped = bot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    return !new RegExp(`User-agent:\\s*${escaped}\\r?\\nAllow:\\s*/`, "m").test(robots)
  })
  check(
    "robots.txt allows all required bots and declares Sitemap",
    missingBots.length === 0 && robots.includes(`Sitemap: ${SITE_ORIGIN}sitemap.xml`),
    missingBots.length ? `missing: ${missingBots.join(", ")}` : `${REQUIRED_BOTS.length} User-agent blocks`
  )

  const sitemapPath = path.join(SITE_DIR, "sitemap.xml")
  const sitemap = existsFile(sitemapPath) ? fs.readFileSync(sitemapPath, "utf8") : ""
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim())
  const lastmods = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((m) => m[1].trim())
  const expectedLocs = [
    SITE_ORIGIN,
    `${SITE_ORIGIN}demo/`,
    `${SITE_ORIGIN}compare/`,
    `${SITE_ORIGIN}index.md`,
    `${SITE_ORIGIN}compare/index.md`,
    `${SITE_ORIGIN}setup.md`,
    `${SITE_ORIGIN}llms.txt`,
    `${SITE_ORIGIN}llms-full.txt`,
  ]
  const missingLocs = expectedLocs.filter((u) => !locs.includes(u))
  const badDates = lastmods.filter((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d))
  const missingFiles = locs.filter((u) => {
    if (!u.startsWith(SITE_ORIGIN)) return true
    const rel = u.slice(SITE_ORIGIN.length)
    const target = rel === "" || rel.endsWith("/") ? path.join(SITE_DIR, rel, "index.html") : path.join(SITE_DIR, rel)
    return !existsFile(target)
  })
  check(
    "sitemap.xml covers all canonical URLs with valid ISO <lastmod> and existing files",
    missingLocs.length === 0 && badDates.length === 0 && missingFiles.length === 0 && locs.length === lastmods.length,
    missingLocs.length ? `missing: ${missingLocs.join(", ")}` : `${locs.length} URL(s)`
  )

  for (const rel of ["llms.txt", "llms-full.txt", "index.md", "compare/index.md", "setup.md"]) {
    const abs = path.join(SITE_DIR, rel)
    const text = existsFile(abs) ? fs.readFileSync(abs, "utf8") : ""
    const hasCore = text.length > 800 && /\bOpen Note Editor\b/.test(text)
    check(`site/${rel} exists and is substantive`, hasCore, `${Buffer.byteLength(text, "utf8")} bytes`)
  }

  const llmsTxt = fs.readFileSync(path.join(SITE_DIR, "llms.txt"), "utf8")
  check(
    "llms.txt links setup.md, index.md, compare/index.md, llms-full.txt, and names owner",
    llmsTxt.includes(`${SITE_ORIGIN}setup.md`) &&
      llmsTxt.includes(`${SITE_ORIGIN}index.md`) &&
      llmsTxt.includes(`${SITE_ORIGIN}compare/index.md`) &&
      llmsTxt.includes(`${SITE_ORIGIN}llms-full.txt`) &&
      llmsTxt.includes(ENTITY.owner.name)
  )

  const pinSha = ENTITY.pins.openNoteEditor.sha
  const pinFiles = ["README.md", "site/index.html", "site/setup.md", "site/index.md", "site/llms.txt"]
  const pinMissing = pinFiles.filter((rel) => !fs.readFileSync(path.join(ROOT, rel), "utf8").includes(pinSha))
  check("install commit pin consistent across README, index.html, setup.md, index.md, llms.txt", pinMissing.length === 0, pinMissing.length ? `missing in: ${pinMissing.join(", ")}` : pinSha.slice(0, 12))
}

function auditHygieneAndFreshness() {
  console.log("\n[hygiene, built staging & generator freshness]")
  const TEXT_EXT = new Set([".html", ".css", ".js", ".mjs", ".ts", ".tsx", ".json", ".md", ".txt", ".svg", ".xml", ".yml"])
  const scanRoots = [
    SITE_DIR,
    path.join(ROOT, "README.md"),
    path.join(ROOT, "CONTRIBUTING.md"),
    path.join(ROOT, "DESIGN.md"),
    path.join(ROOT, "package.json"),
    path.join(ROOT, "scripts", "entity.json"),
    path.join(ROOT, "scripts", "aeo-gen.mjs"),
    path.join(ROOT, "scripts", "build-site.mjs"),
    path.join(ROOT, ".github", "workflows", "pages.yml"),
  ]
  const hits = []
  let scanned = 0
  const scanFile = (full) => {
    if (!TEXT_EXT.has(path.extname(full).toLowerCase())) return
    scanned += 1
    const rel = path.relative(ROOT, full)
    const lines = fs.readFileSync(full, "utf8").split("\n")
    lines.forEach((line, idx) => {
      for (const re of FORBIDDEN_PATTERNS) {
        const m = re.exec(line)
        if (m) hits.push(`${rel}:${idx + 1} "${m[0]}"`)
      }
      const banned = findBannedTerms(line)
      if (banned.length) hits.push(`${rel}:${idx + 1} (hash ${banned.join(",")})`)
    })
  }
  const walk = (target) => {
    if (!fs.existsSync(target)) return
    const st = fs.statSync(target)
    if (st.isFile()) return scanFile(target)
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue
      walk(path.join(target, entry.name))
    }
  }
  for (const r of scanRoots) walk(r)
  check("zero forbidden strings or local paths in published/public files", hits.length === 0, hits.length ? hits.slice(0, 5).join(", ") : `${scanned} file(s) clean`)

  if (fs.existsSync(BUILT_DIR)) {
    const requiredBuilt = ["compare/index.html", "compare/index.md", "index.md", "setup.md", "llms.txt", "llms-full.txt", "favicon.ico", "track.js", "robots.txt", "sitemap.xml", ".nojekyll"]
    const missingBuilt = requiredBuilt.filter((rel) => !existsFile(path.join(BUILT_DIR, rel)))
    const forbiddenBuilt = ["aeo-gen.mjs", "aeo-audit.mjs", "entity.json", "track-smoke.mjs", "docs/growth-learnings.md", "scripts/aeo-gen.mjs", "scripts/aeo-audit.mjs", "scripts/entity.json", "scripts/track-smoke.mjs"]
      .filter((rel) => fs.existsSync(path.join(BUILT_DIR, rel)))
    check(
      ".site/ staging includes all AEO outputs and excludes generator scripts",
      missingBuilt.length === 0 && forbiddenBuilt.length === 0,
      missingBuilt.length ? `missing: ${missingBuilt.join(", ")}` : forbiddenBuilt.length ? `leaked: ${forbiddenBuilt.join(", ")}` : `${requiredBuilt.length} files verified`
    )
  }

  let genOk = false
  let genDetail = ""
  try {
    genDetail = execFileSync(process.execPath, [path.join(HERE, "aeo-gen.mjs"), "--check"], { encoding: "utf8" }).trim()
    genOk = true
  } catch (err) {
    genDetail = (err.stderr || err.message || "").trim().split("\n")[0]
  }
  check("aeo-gen.mjs --check passes (generated outputs match source)", genOk, genDetail)
}

async function auditHttp(baseUrl) {
  console.log(`\n[HTTP 200 and MIME checks @ ${baseUrl}]`)
  const endpoints = [
    ["/", "text/html"],
    ["/demo/", "text/html"],
    ["/compare/", "text/html"],
    ["/robots.txt", "text/plain"],
    ["/sitemap.xml", "application/xml"],
    ["/llms.txt", "text/plain"],
    ["/llms-full.txt", "text/plain"],
    ["/index.md", "text/markdown"],
    ["/compare/index.md", "text/markdown"],
    ["/setup.md", "text/markdown"],
    ["/assets/og.jpg", "image/jpeg"],
  ]
  for (const [ep, expectedMime] of endpoints) {
    try {
      const res = await fetch(`${baseUrl}${ep}`)
      const ct = res.headers.get("content-type") || ""
      check(`GET ${ep} -> 200 ${expectedMime}`, res.status === 200 && ct.toLowerCase().includes(expectedMime), `status=${res.status}, content-type=${ct}`)
    } catch (err) {
      check(`GET ${ep} -> 200 ${expectedMime}`, false, err.message)
    }
  }
}

function subpage(relPath, expectedCanonical) {
  console.log(`\n[subpage: site/${relPath}]`)
  const absPath = path.join(SITE_DIR, relPath)
  if (!existsFile(absPath)) {
    check(`site/${relPath} exists`, false, `missing: ${absPath}`)
    return
  }
  const html = fs.readFileSync(absPath, "utf8")
  const canonicals = extractLinksByRel(html, "canonical").map((l) => l.href)
  check(`site/${relPath}: single exact canonical`, canonicals.length === 1 && canonicals[0] === expectedCanonical, canonicals.join(", "))
  const ogUrl = extractMetaValues(html, "property", "og:url")
  const ogTitle = extractMetaValues(html, "property", "og:title")
  const ogDesc = extractMetaValues(html, "property", "og:description")
  const ogImg = extractMetaValues(html, "property", "og:image")
  const ogAlt = extractMetaValues(html, "property", "og:image:alt")
  const twCard = extractMetaValues(html, "name", "twitter:card")
  const twTitle = extractMetaValues(html, "name", "twitter:title")
  const twDesc = extractMetaValues(html, "name", "twitter:description")
  const twImg = extractMetaValues(html, "name", "twitter:image")
  const twAlt = extractMetaValues(html, "name", "twitter:image:alt")
  check(`site/${relPath}: complete OG + Twitter tags`, Boolean(
    ogUrl[0] === expectedCanonical &&
    ogTitle.length === 1 && ogDesc.length === 1 && ogImg.length === 1 && ogAlt.length === 1 &&
    twCard[0] === "summary_large_image" && twTitle.length === 1 && twDesc.length === 1 && twImg.length === 1 && twAlt.length === 1
  ))
  const blocks = extractJsonLdBlocks(html)
  let parsed = null
  if (blocks.length === 1) {
    try { parsed = JSON.parse(blocks[0]) } catch {}
  }
  const graph = Array.isArray(parsed?.["@graph"]) ? parsed["@graph"] : null
  check(`site/${relPath}: single valid JSON-LD @graph`, Boolean(blocks.length === 1 && parsed?.["@context"] === "https://schema.org" && graph))
  if (graph) {
    const byType = (t) => graph.find((n) => n["@type"] === t)
    const person = byType("Person")
    const website = byType("WebSite")
    const webpage = byType("WebPage")
    const crumb = byType("BreadcrumbList")
    check(`site/${relPath}: Person, WebSite, WebPage, BreadcrumbList complete`, Boolean(
      person &&
      person.name === ENTITY.owner.name &&
      person.alternateName === ENTITY.owner.alternateName &&
      person.url === ENTITY.owner.url &&
      Array.isArray(person.sameAs) &&
      ENTITY.owner.sameAs.every((u) => person.sameAs.includes(u)) &&
      website && website["@id"] === `${SITE_ORIGIN}#website` && website.url === SITE_ORIGIN &&
      webpage && webpage.url === expectedCanonical && webpage.isPartOf?.["@id"] === `${SITE_ORIGIN}#website` &&
      crumb && Array.isArray(crumb.itemListElement) && crumb.itemListElement.length >= 2
    ))
  }
}

async function main() {
  console.log(`Open Note Editor AEO & SEO Audit — ${ROOT}`)
  auditHtmlPage({
    relPath: "index.html",
    expectedCanonical: SITE_ORIGIN,
    expectFaqPage: false,
    expectedGraphTypes: ["Person", "WebSite", "SoftwareApplication", "SoftwareSourceCode", "WebPage"],
    minTables: 1,
  })
  auditHtmlPage({
    relPath: "compare/index.html",
    expectedCanonical: `${SITE_ORIGIN}compare/`,
    expectFaqPage: true,
    expectedGraphTypes: ["Person", "WebSite", "SoftwareApplication", "SoftwareSourceCode", "WebPage", "BreadcrumbList", "FAQPage"],
    minTables: 3,
    checkInlineCssHex: true,
  })
  subpage("demo/index.html", `${SITE_ORIGIN}demo/`)
  auditGeneratedTextArtifacts()
  auditHygieneAndFreshness()
  if (BASE_URL) await auditHttp(BASE_URL)

  console.log(`\nSummary: ${passed} passed, ${failed} failed`)
  if (failed > 0) {
    for (const f of failures) console.error(`  FAIL: ${f}`)
    process.exit(1)
  }
}

await main()
