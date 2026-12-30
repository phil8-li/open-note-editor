/**
 * Offline bilingual local-heading suggestions with zero network requests.
 *
 * Includes four synthetic notes (mixed ZH/EN with 3 headings, Chinese with 3 headings,
 * English with 2 headings, and a 0-candidate control) and three independent usage patterns:
 *   1. Preview: inspect `localHeadingPlan` without modifying the note.
 *   2. Partial accept: apply only the chosen candidate IDs via `createScopedNoteFormatTransaction`.
 *   3. Direct apply: apply every candidate ID via `createScopedNoteFormatTransaction`.
 *
 * Sparse plans are applied strictly with `createScopedNoteFormatTransaction` (never padded to a
 * whole-note plan, because whole-note format plans allow only heading levels 2 and 3 and cannot
 * represent an existing level-1 heading).
 *
 * Run: `node examples/local-headings.mjs`
 */
import {
  createScopedNoteFormatTransaction,
  localHeadingPlan,
  noteFormatSources,
} from "../dist/core.js"
import { createNoteSession } from "../dist/engine/index.js"

function check(condition, message) {
  if (!condition) throw new Error(message)
}

function sameList(actual, expected, message) {
  check(
    actual.length === expected.length && actual.every((value, index) => value === expected[index]),
    `${message}: expected [${expected.join(", ")}], got [${actual.join(", ")}]`,
  )
}

export const LOCAL_HEADING_NOTES = {
  mixed: {
    expectedIds: ["m-h1", "m-h2", "m-h3"],
    blocks: [
      { id: "m-title", type: "heading", props: { level: 1 }, content: "Q2 发布记录" },
      { id: "m-h1", type: "paragraph", content: "Overview" },
      { id: "m-p1", type: "paragraph", content: "本周完成核心同步与离线标题预览的联调测试，所有用例均已通过。" },
      { id: "m-h2", type: "paragraph", content: "核心指标：" },
      { id: "m-p2", type: "paragraph", content: "P95 edit latency stayed below 8 ms across ten thousand synthetic blocks." },
      { id: "m-h3", type: "paragraph", content: "Next steps" },
      { id: "m-p3", type: "paragraph", content: "继续补齐双语示例与浏览器回归验证，确认发布清单没有遗漏。" },
    ],
  },
  chinese: {
    expectedIds: ["z-h1", "z-h2", "z-h3"],
    blocks: [
      { id: "z-h1", type: "paragraph", content: "背景说明" },
      { id: "z-p1", type: "paragraph", content: "这份示例笔记完全在本地运行，用于验证离线标题建议在纯中文段落中的表现。" },
      { id: "z-h2", type: "paragraph", content: "实施步骤：" },
      { id: "z-p2", type: "paragraph", content: "先读取全部符合条件的段落，再由用户预览并勾选要应用的部分，最后一次性提交。" },
      { id: "z-h3", type: "paragraph", content: "风险提示" },
      { id: "z-p3", type: "paragraph", content: "任何候选标题都不会改写正文字符，撤销一步即可恢复到未格式化的原始文档。" },
    ],
  },
  english: {
    expectedIds: ["e-h1", "e-h2"],
    blocks: [
      { id: "e-h1", type: "paragraph", content: "Agenda:" },
      { id: "e-p1", type: "paragraph", content: "Review the rollout checklist, confirm fallback behavior, and assign owners for each check." },
      { id: "e-h2", type: "paragraph", content: "Action items" },
      { id: "e-p2", type: "paragraph", content: "Verify offline execution, capture final package metrics, and archive the synthetic sample notes." },
    ],
  },
  control: {
    expectedIds: [],
    blocks: [
      { id: "c-1", type: "paragraph", content: "This sentence ends with a period." },
      { id: "c-2", type: "paragraph", content: "这一句以中文句号结尾，不应被识别为标题，哪怕后面还有更长的正文内容。" },
      { id: "c-3", type: "bulletListItem", content: "List item:" },
      { id: "c-4", type: "paragraph", content: `${"a".repeat(64)}:` },
      { id: "c-5", type: "paragraph", content: "Trailing line" },
    ],
  },
}

/** Pattern 1: preview candidates without mutating the note. */
export function runPreviewPattern(blocks, selected = null) {
  const session = createNoteSession(blocks)
  const before = session.state.doc
  const sources = noteFormatSources(before)
  const plan = localHeadingPlan(sources, selected)
  check(session.state.doc.eq(before), "preview must not modify the document")
  return {
    plan,
    candidateIds: plan.blocks.map(block => block.id),
    unchanged: true,
  }
}

/** Pattern 2: accept only a chosen subset of candidate IDs in one atomic Undo step. */
export function runPartialAcceptPattern(blocks, acceptedIds, selected = null) {
  const session = createNoteSession(blocks)
  const snapshot = session.state.doc
  const plan = localHeadingPlan(noteFormatSources(snapshot), selected)
  const wanted = new Set(acceptedIds)
  const chosen = plan.blocks.filter(block => wanted.has(block.id))
  const ids = chosen.map(block => block.id)
  if (!ids.length) {
    return { appliedIds: [], remainingIds: plan.blocks.map(block => block.id), file: session.toFile(), undone: false }
  }
  const edit = createScopedNoteFormatTransaction(session.state, snapshot, ids, { blocks: chosen })
  check(Boolean(edit), "expected a scoped transaction for accepted heading candidates")
  session.dispatch(edit.transaction)
  check(session.state.doc.textContent === snapshot.textContent, "partial accept must preserve exact text")
  const file = session.toFile()
  const remainingIds = localHeadingPlan(noteFormatSources(session.state.doc), selected).blocks.map(block => block.id)
  const undone = session.undo()
  check(undone && session.state.doc.eq(snapshot), "single undo must restore the original note")
  return { appliedIds: ids, remainingIds, file, undone }
}

/** Pattern 3: apply all suggested heading candidates in one atomic Undo step. */
export function runDirectApplyPattern(blocks, selected = null) {
  const session = createNoteSession(blocks)
  const snapshot = session.state.doc
  const plan = localHeadingPlan(noteFormatSources(snapshot), selected)
  const ids = plan.blocks.map(block => block.id)
  if (!ids.length) {
    return { appliedIds: [], afterRepeatIds: [], file: session.toFile(), undone: false }
  }
  const edit = createScopedNoteFormatTransaction(session.state, snapshot, ids, plan)
  check(Boolean(edit), "expected a scoped transaction for heading candidates")
  session.dispatch(edit.transaction)
  check(session.state.doc.textContent === snapshot.textContent, "direct apply must preserve exact text")
  const file = session.toFile()
  const afterRepeatIds = localHeadingPlan(noteFormatSources(session.state.doc), selected).blocks.map(block => block.id)
  sameList(afterRepeatIds, [], "repeated execution must produce zero new edits")
  const undone = session.undo()
  check(undone && session.state.doc.eq(snapshot), "single undo must restore the original note")
  return { appliedIds: ids, afterRepeatIds, file, undone }
}

export function runLocalHeadingsExample(log = () => {}) {
  const summary = {}
  for (const [name, sample] of Object.entries(LOCAL_HEADING_NOTES)) {
    const preview = runPreviewPattern(sample.blocks)
    sameList(preview.candidateIds, sample.expectedIds, `${name}: preview`)

    const subset = sample.expectedIds.slice(0, Math.ceil(sample.expectedIds.length / 2))
    const partial = runPartialAcceptPattern(sample.blocks, subset)
    sameList(partial.appliedIds, subset, `${name}: partial applied`)
    sameList(partial.remainingIds, sample.expectedIds.slice(subset.length), `${name}: partial remaining`)
    for (const block of partial.file.blocks) {
      if (subset.includes(block.id)) {
        check(block.type === "heading", `${name}: partial block type`)
        check(block.props.level === 2, `${name}: partial block level`)
      }
    }

    const direct = runDirectApplyPattern(sample.blocks)
    sameList(direct.appliedIds, sample.expectedIds, `${name}: direct applied`)
    sameList(direct.afterRepeatIds, [], `${name}: direct idempotent`)
    for (const block of direct.file.blocks) {
      if (sample.expectedIds.includes(block.id)) {
        check(block.type === "heading", `${name}: direct block type`)
        check(block.props.level === 2, `${name}: direct block level`)
      }
    }

    summary[name] = { preview: preview.candidateIds, partial: partial.appliedIds, direct: direct.appliedIds }
    log(`${name}: preview=${preview.candidateIds.length} partial=${partial.appliedIds.length} direct=${direct.appliedIds.length}`)
  }
  // Confirm existing level-1 heading in the mixed note survived sparse scoped application.
  const mixedDirect = runDirectApplyPattern(LOCAL_HEADING_NOTES.mixed.blocks)
  check(mixedDirect.file.blocks[0].type === "heading", "mixed H1 type")
  check(mixedDirect.file.blocks[0].props.level === 1, "mixed H1 level")
  return summary
}

if (typeof process !== "undefined" && process.versions?.node && process.argv?.[1]) {
  const isMain = import.meta.main || await (async () => {
    const fsMod = "node:fs"
    const urlMod = "node:url"
    const [{ realpathSync }, { pathToFileURL }] = await Promise.all([import(/* @vite-ignore */ fsMod), import(/* @vite-ignore */ urlMod)])
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
  })()
  if (isMain) {
    runLocalHeadingsExample(console.log)
    console.log("Local headings example OK")
  }
}
