// src/format-detector.ts
var FORMATABLE_TEXT_KINDS = /* @__PURE__ */ new Set(["paragraph", "heading", "bulletListItem", "numberedListItem"]);
var ALREADY_FORMATTED_KINDS = /* @__PURE__ */ new Set(["heading", "bulletListItem", "numberedListItem", "checkListItem", "quote"]);
var RICH_OR_OPAQUE_KINDS = /* @__PURE__ */ new Set(["image", "video", "audio", "table", "codeBlock", "file", "divider"]);
var TEXT_SIBLING_KINDS = /* @__PURE__ */ new Set(["paragraph", "bulletListItem", "numberedListItem", "checkListItem", "quote"]);
var LIST_INTENT_HEADING_RE = /\b(?:findings?|questions?|actions?|items?|follow-?ups?|next steps|highlights?|risks?|takeaways?|todos?)\b|待办|要点|问题|发现|事项/iu;
var EN_STEP_RE = /(?:^|(?<=\s))step\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b[:.)]?\s*/giu;
var EN_ORDINAL_RE = /(?:^|(?<=\s))(?:First|Second|Third|Fourth|Fifth),\s*/gu;
var NUM_ORDINAL_RE = /(?:^|(?<=[\s;；。！？\n]))(\d{1,2})[.)]\s+(?=\S)/gu;
var ZH_ORDINAL_RE = /(?:^|(?<=[。！？；，,\s\n]))(?:第[一二三四五六七八九十\d]+[、.：:，,\s]?|首先[，,：:]?|其次[，,：:]?|最后[，,：:]?)/gu;
var INLINE_BULLET_RE = /(?:^|(?<=[\s\n;；。！？]))[-•*]\s+(?=\S)/gu;
var INLINE_TODO_RE = /(?:(?:^|(?<=[\s\n;；。！？，,]))todo(?:\s*[:：-]\s*|\s+)|待办(?:事项)?(?:\s*[:：]\s*|\s+))(?=\S)/giu;
var FILLER_RE = /(?:(?:^|(?<=\s))(?:uh|um|like|you know)(?=\s|$)|那个|然后呢|就是说|嗯(?=\s))/giu;
var HEADING_DISQUALIFYING_PREFIX_RE = /^(?:[-•*]|\d+[.)]|Step\s+\d+|First,|Second,|Third,|Fourth,|Fifth,|首先|其次|最后|第[一二三四五六七八九十\d]+)/iu;
var OPPORTUNITY_COPY = {
  "ordinal-steps": {
    priority: 100,
    label: "Format steps",
    ariaLabel: "Auto-format as numbered steps",
    tooltip: "Turn inline steps into a numbered list"
  },
  "parallel-list": {
    priority: 85,
    label: "Make list",
    ariaLabel: "Auto-format as bullet list",
    tooltip: "Split parallel items into a bullet list"
  },
  "dense-paragraph": {
    priority: 75,
    label: "Split text",
    ariaLabel: "Auto-format and split dense paragraph",
    tooltip: "Break long paragraph at topic shift"
  },
  "section-heading": {
    priority: 55,
    label: "Make heading",
    ariaLabel: "Auto-format as section heading",
    tooltip: "Promote short label into a section heading"
  }
};
var blockAnalysisCache = /* @__PURE__ */ new WeakMap();
function computeExcerpt(text) {
  const cleaned = text.replace(/\s+/gu, " ").trim().replace(/^["“”‘’'「『]+/u, "");
  if (!cleaned) return "";
  if (/[\u3400-\u9fff\u3040-\u30ff]/u.test(cleaned.slice(0, 8))) {
    return cleaned.length > 14 ? `${cleaned.slice(0, 14)}\u2026` : cleaned;
  }
  const words = cleaned.split(" ");
  return words.length > 6 ? `${words.slice(0, 6).join(" ")}\u2026` : cleaned;
}
function analyzeBlockContainer(node) {
  const cached = blockAnalysisCache.get(node);
  if (cached) return cached;
  const body = node.firstChild;
  const id = typeof node.attrs.id === "string" ? node.attrs.id : "";
  if (!body) {
    const empty = {
      id,
      kind: "",
      text: "",
      plain: false,
      isToggleable: false,
      isRich: false,
      visible: false,
      hasOrdinal: false,
      hasInlineList: false,
      dense: false,
      headingCandidate: false,
      colonLabel: false,
      listIntentHeading: false,
      sentenceCountAtLeast2: false,
      excerpt: ""
    };
    blockAnalysisCache.set(node, empty);
    return empty;
  }
  const kind = body.type.name;
  const isRich = RICH_OR_OPAQUE_KINDS.has(kind);
  if (isRich) {
    const rich = {
      id,
      kind,
      text: "",
      plain: false,
      isToggleable: false,
      isRich: true,
      visible: true,
      hasOrdinal: false,
      hasInlineList: false,
      dense: false,
      headingCandidate: false,
      colonLabel: false,
      listIntentHeading: false,
      sentenceCountAtLeast2: false,
      excerpt: ""
    };
    blockAnalysisCache.set(node, rich);
    return rich;
  }
  const { text, plain } = extractBodyText(body);
  const visible = text.replaceAll("\uFFFC", "").trim().length > 0;
  const isToggleable = Boolean(body.attrs?.isToggleable);
  const headingCandidate = visible && isSectionHeadingCandidateText(text);
  const colonLabel = visible && isColonLabelText(text);
  const listIntentHeading = visible && (kind === "heading" || kind === "paragraph" && headingCandidate) && LIST_INTENT_HEADING_RE.test(text);
  let hasOrdinal = false;
  let hasInlineList = false;
  let dense = false;
  let sentenceCountAtLeast2 = false;
  if (visible && id && plain && !isToggleable && kind === "paragraph") {
    hasOrdinal = hasOrdinalSteps(text);
    if (!hasOrdinal) {
      const sentences = splitSentences(text);
      sentenceCountAtLeast2 = sentences.length >= 2;
      hasInlineList = hasInlineListMarkers(text);
      if (!hasInlineList) dense = isDenseParagraph(text, sentences);
    }
  }
  const entry = {
    id,
    kind,
    text,
    plain,
    isToggleable,
    isRich: false,
    visible,
    hasOrdinal,
    hasInlineList,
    dense,
    headingCandidate,
    colonLabel,
    listIntentHeading,
    sentenceCountAtLeast2,
    excerpt: visible ? computeExcerpt(text) : ""
  };
  blockAnalysisCache.set(node, entry);
  return entry;
}
function evaluateEntryOpportunity(entry, prev, next) {
  if (!entry.visible || !entry.id || entry.isRich || entry.isToggleable || !entry.plain) return null;
  if (ALREADY_FORMATTED_KINDS.has(entry.kind)) return null;
  if (entry.kind !== "paragraph") return null;
  if (entry.hasOrdinal) return makeOpportunity(entry.id, "ordinal-steps");
  const prevIsListIntentHeading = Boolean(prev && !prev.isRich && prev.listIntentHeading);
  if (prevIsListIntentHeading && entry.sentenceCountAtLeast2 || entry.hasInlineList) {
    return makeOpportunity(entry.id, "parallel-list");
  }
  if (entry.dense) return makeOpportunity(entry.id, "dense-paragraph");
  if (!next || next.isRich || !TEXT_SIBLING_KINDS.has(next.kind)) return null;
  const isHeading = /[:：]\s*$/u.test(entry.text) && next.kind === "paragraph" ? entry.colonLabel && introduces(entry.text, next.text) : entry.headingCandidate;
  if (isHeading) {
    return makeOpportunity(entry.id, "section-heading");
  }
  return null;
}
function extractBodyText(body) {
  let text = "";
  let plain = true;
  body.forEach((inline) => {
    if (inline.isText) text += inline.text;
    else if (inline.type.name === "hardBreak") text += "\n";
    else if (inline.isInline && inline.isAtom) text += "\uFFFC";
    else plain = false;
  });
  return { text, plain };
}
function computeCjkRatio(text) {
  const compact = text.replace(/\s+/gu, "");
  if (!compact.length) return 0;
  const cjk = compact.match(/[\u3400-\u9fff\u3000-\u303f\u3040-\u30ff]/gu)?.length ?? 0;
  return cjk / compact.length;
}
function splitSentences(text) {
  const breaks = [];
  const re = /(?:[.!?]["”'’)]*\s+|[。！？][”’」』）】]*\s*)/gu;
  for (const match of text.matchAll(re)) {
    const end = (match.index ?? 0) + match[0].length;
    if (end > 0 && end < text.length) breaks.push(end);
  }
  if (!breaks.length) return [text];
  const raw = [];
  let cursor = 0;
  for (const pos of breaks) {
    raw.push(text.slice(cursor, pos));
    cursor = pos;
  }
  raw.push(text.slice(cursor));
  const merged = [];
  for (const part of raw) {
    if (merged.length && part.trim().length < 10) {
      merged[merged.length - 1] += part;
    } else {
      merged.push(part);
    }
  }
  return merged;
}
function countSpacedMatches(text, re, minGap = 4) {
  let count = 0;
  let lastIndex = -Infinity;
  for (const match of text.matchAll(re)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex + minGap) {
      count++;
      lastIndex = idx;
    }
  }
  return count;
}
function hasSequentialNumericOrdinals(text) {
  const items = [];
  for (const match of text.matchAll(NUM_ORDINAL_RE)) {
    const idx = match.index ?? 0;
    const num = Number(match[1]);
    if (!Number.isInteger(num) || num < 1) continue;
    if (items.length === 0 || idx > items[items.length - 1].idx + 4) {
      items.push({ num, idx });
    }
  }
  if (items.length < 2) return false;
  let sequential = 1;
  for (let i = 1; i < items.length; i++) {
    if (items[i].num === items[i - 1].num + 1) {
      sequential++;
      if (sequential >= 2 && items[i - 1].num <= 2) return true;
    }
  }
  return false;
}
function hasOrdinalSteps(text) {
  if (countSpacedMatches(text, EN_STEP_RE) >= 2) return true;
  if (countSpacedMatches(text, EN_ORDINAL_RE) >= 2) return true;
  if (countSpacedMatches(text, ZH_ORDINAL_RE) >= 2) return true;
  if (hasSequentialNumericOrdinals(text)) return true;
  return false;
}
function hasInlineListMarkers(text) {
  if (countSpacedMatches(text, INLINE_BULLET_RE) >= 2) return true;
  if (countSpacedMatches(text, INLINE_TODO_RE) >= 2) return true;
  return false;
}
function isSectionHeadingCandidateText(text) {
  if (text.includes("\uFFFC")) return false;
  const trimmed = text.trim();
  if (trimmed.length < 2 || trimmed.length > 48) return false;
  if (/[\r\n.!?。！？]/u.test(trimmed)) return false;
  if (HEADING_DISQUALIFYING_PREFIX_RE.test(trimmed)) return false;
  return true;
}
function isColonLabelText(text) {
  const trimmed = text.trim();
  return trimmed.length >= 2 && trimmed.length <= 80 && /[:：]$/u.test(trimmed) && !/^[:：]+$/u.test(trimmed) && !/[\r\n\uFFFC。！？]|[.!?]["”'’)]*\s/u.test(trimmed) && !HEADING_DISQUALIFYING_PREFIX_RE.test(trimmed);
}
function introduces(label, body) {
  const width = (text) => text.trim().length + (text.match(/[\u3040-\u30ff\u3400-\u9fff]/gu)?.length ?? 0);
  return width(body) >= Math.max(40, 2 * width(label));
}
function isDenseParagraph(text, sentences) {
  const trimmed = text.trim();
  const cjk = computeCjkRatio(trimmed);
  if (cjk > 0.3) {
    if (trimmed.length >= 95 && sentences.length >= 3) return true;
  } else {
    if (trimmed.length >= 260 && sentences.length >= 3) return true;
  }
  const hasTerminalPunct = /[.!?。！？]/u.test(trimmed);
  if (!hasTerminalPunct) {
    if (cjk > 0.3 && trimmed.length >= 95 || cjk <= 0.3 && trimmed.length >= 200) return true;
    const fillers = countSpacedMatches(trimmed, FILLER_RE, 1);
    if (fillers >= 2 && (cjk > 0.3 && trimmed.length >= 60 || cjk <= 0.3 && trimmed.length >= 120)) {
      return true;
    }
  }
  return false;
}
function makeOpportunity(blockId, reason) {
  const meta = OPPORTUNITY_COPY[reason];
  return {
    blockId,
    blockIds: [blockId],
    reason,
    label: meta.label,
    ariaLabel: meta.ariaLabel,
    tooltip: meta.tooltip,
    priority: meta.priority
  };
}
function detectFormatOpportunities(doc) {
  const entries = [];
  const group = doc.firstChild;
  if (group && group.type.name === "blockGroup") {
    for (let i = 0; i < group.childCount; i++) {
      const node = group.child(i);
      if (node.type.name !== "blockContainer") continue;
      const entry = analyzeBlockContainer(node);
      if (entry.visible) entries.push(entry);
    }
  } else {
    doc.descendants((node) => {
      if (node.type.name !== "blockContainer") return;
      const entry = analyzeBlockContainer(node);
      if (entry.visible) entries.push(entry);
      return false;
    });
  }
  const opportunities = [];
  for (let i = 0; i < entries.length; i++) {
    const opp = evaluateEntryOpportunity(
      entries[i],
      i > 0 ? entries[i - 1] : null,
      i + 1 < entries.length ? entries[i + 1] : null
    );
    if (opp) opportunities.push(opp);
  }
  return opportunities;
}
function updateFormatOpportunities(prevDoc, prevOpportunities, transaction) {
  if (!transaction.docChanged) return [...prevOpportunities];
  const nextDoc = transaction.doc;
  const oldGroup = prevDoc.firstChild;
  const newGroup = nextDoc.firstChild;
  if (!oldGroup || !newGroup || oldGroup.type.name !== "blockGroup" || newGroup.type.name !== "blockGroup" || oldGroup.childCount === 0 || newGroup.childCount === 0) {
    return detectFormatOpportunities(nextDoc);
  }
  const oldCount = oldGroup.childCount;
  const newCount = newGroup.childCount;
  let minOldPos = Infinity;
  let maxOldPos = -1;
  let minNewPos = Infinity;
  let maxNewPos = -1;
  let mapped = false;
  const recordStepRange = (toOld, toNew, oFrom, oTo, nFrom, nTo) => {
    mapped = true;
    const origFrom = toOld.invert().map(oFrom, -1);
    const origTo = toOld.invert().map(oTo, 1);
    const finalFrom = toNew.map(nFrom, -1);
    const finalTo = toNew.map(nTo, 1);
    if (origFrom < minOldPos) minOldPos = origFrom;
    if (origTo > maxOldPos) maxOldPos = origTo;
    if (finalFrom < minNewPos) minNewPos = finalFrom;
    if (finalTo > maxNewPos) maxNewPos = finalTo;
  };
  for (let i = 0; i < transaction.mapping.maps.length; i++) {
    const map = transaction.mapping.maps[i];
    const toOld = transaction.mapping.slice(0, i);
    const toNew = transaction.mapping.slice(i + 1);
    let stepMapped = false;
    map.forEach((oFrom, oTo, nFrom, nTo) => {
      stepMapped = true;
      recordStepRange(toOld, toNew, oFrom, oTo, nFrom, nTo);
    });
    if (!stepMapped) {
      const step = transaction.steps[i];
      if (typeof step?.pos === "number") {
        if (step.pos <= 0) return detectFormatOpportunities(nextDoc);
        const docBeforeStep = transaction.docs[i];
        const node = docBeforeStep?.nodeAt(step.pos);
        const end = node ? step.pos + Math.max(1, node.nodeSize - 1) : step.pos;
        recordStepRange(toOld, toNew, step.pos, end, step.pos, end);
      } else if (typeof step?.from === "number" && typeof step?.to === "number") {
        recordStepRange(toOld, toNew, step.from, step.to, step.from, step.to);
      } else {
        return detectFormatOpportunities(nextDoc);
      }
    }
  }
  if (!mapped) return detectFormatOpportunities(nextDoc);
  const childIndexAt = (doc, pos, count) => {
    const clamped = Math.max(1, Math.min(pos, doc.content.size - 1));
    const $p = doc.resolve(clamped);
    if ($p.depth >= 1) return Math.min(count - 1, Math.max(0, $p.index(1)));
    return 0;
  };
  const rawOldStart = childIndexAt(prevDoc, minOldPos, oldCount);
  const rawOldEnd = childIndexAt(prevDoc, maxOldPos, oldCount);
  const rawNewStart = childIndexAt(nextDoc, minNewPos, newCount);
  const rawNewEnd = childIndexAt(nextDoc, maxNewPos, newCount);
  let oldStart = rawOldStart;
  let newStart = rawNewStart;
  let visBefore = 0;
  while (oldStart > 0 && newStart > 0 && visBefore < 2) {
    oldStart--;
    newStart--;
    const node = newGroup.child(newStart);
    if (node.type.name === "blockContainer" && analyzeBlockContainer(node).visible) visBefore++;
  }
  let oldEnd = rawOldEnd;
  let newEnd = rawNewEnd;
  let visAfter = 0;
  while (oldEnd < oldCount - 1 && newEnd < newCount - 1 && visAfter < 2) {
    oldEnd++;
    newEnd++;
    const node = newGroup.child(newEnd);
    if (node.type.name === "blockContainer" && analyzeBlockContainer(node).visible) visAfter++;
  }
  if (oldStart !== newStart || oldCount - 1 - oldEnd !== newCount - 1 - newEnd || oldStart > 0 && oldGroup.child(oldStart - 1) !== newGroup.child(newStart - 1) || oldEnd < oldCount - 1 && oldGroup.child(oldEnd + 1) !== newGroup.child(newEnd + 1)) {
    return detectFormatOpportunities(nextDoc);
  }
  const dirtyOldIds = /* @__PURE__ */ new Set();
  for (let i = oldStart; i <= oldEnd; i++) {
    const node = oldGroup.child(i);
    if (node.type.name === "blockContainer" && typeof node.attrs.id === "string" && node.attrs.id) {
      dirtyOldIds.add(node.attrs.id);
    }
  }
  let prevContext = null;
  for (let i = newStart - 1; i >= 0; i--) {
    const node = newGroup.child(i);
    if (node.type.name !== "blockContainer") continue;
    const e = analyzeBlockContainer(node);
    if (e.visible) {
      prevContext = e;
      break;
    }
  }
  let nextContext = null;
  for (let i = newEnd + 1; i < newCount; i++) {
    const node = newGroup.child(i);
    if (node.type.name !== "blockContainer") continue;
    const e = analyzeBlockContainer(node);
    if (e.visible) {
      nextContext = e;
      break;
    }
  }
  const windowEntries = [];
  for (let i = newStart; i <= newEnd; i++) {
    const node = newGroup.child(i);
    if (node.type.name !== "blockContainer") continue;
    const e = analyzeBlockContainer(node);
    if (e.visible) windowEntries.push(e);
  }
  const windowOpps = [];
  for (let i = 0; i < windowEntries.length; i++) {
    const prevEntry = i > 0 ? windowEntries[i - 1] : prevContext;
    const nextEntry = i + 1 < windowEntries.length ? windowEntries[i + 1] : nextContext;
    const opp = evaluateEntryOpportunity(windowEntries[i], prevEntry, nextEntry);
    if (opp) windowOpps.push(opp);
  }
  let firstDirtyOppIdx = -1;
  let lastDirtyOppIdx = -1;
  for (let i = 0; i < prevOpportunities.length; i++) {
    if (dirtyOldIds.has(prevOpportunities[i].blockId)) {
      if (firstDirtyOppIdx < 0) firstDirtyOppIdx = i;
      lastDirtyOppIdx = i;
    }
  }
  if (firstDirtyOppIdx >= 0) {
    const out2 = prevOpportunities.slice(0, firstDirtyOppIdx);
    out2.push(...windowOpps);
    for (let i = lastDirtyOppIdx + 1; i < prevOpportunities.length; i++) out2.push(prevOpportunities[i]);
    return out2;
  }
  if (windowOpps.length === 0) return [...prevOpportunities];
  if (prevOpportunities.length === 0) return windowOpps;
  const prevOppIndex = /* @__PURE__ */ new Map();
  for (let i = 0; i < prevOpportunities.length; i++) prevOppIndex.set(prevOpportunities[i].blockId, i);
  let insertAt = 0;
  for (let i = oldStart - 1; i >= 0; i--) {
    const id = oldGroup.child(i).attrs?.id;
    if (typeof id === "string") {
      const idx = prevOppIndex.get(id);
      if (idx !== void 0) {
        insertAt = idx + 1;
        break;
      }
    }
  }
  const out = prevOpportunities.slice(0, insertAt);
  out.push(...windowOpps);
  for (let i = insertAt; i < prevOpportunities.length; i++) out.push(prevOpportunities[i]);
  return out;
}
function transactionStaysInTextblock(transaction) {
  if (transaction.before.firstChild?.childCount !== transaction.doc.firstChild?.childCount) return false;
  return transaction.mapping.maps.every((map, index) => {
    let inline = true;
    let hasRange = false;
    map.forEach((from, to, nextFrom, nextTo) => {
      hasRange = true;
      const before = transaction.docs[index].resolve(from);
      const after = (transaction.docs[index + 1] ?? transaction.doc).resolve(nextFrom);
      if (!before.parent.isTextblock || to > before.end() || nextTo > after.end() || !before.parent.sameMarkup(after.parent)) {
        inline = false;
      }
    });
    return inline && hasRange;
  });
}
function hasStructuralBlockChange(transaction) {
  const oldGroup = transaction.before.firstChild;
  const newGroup = transaction.doc.firstChild;
  if (!oldGroup || !newGroup || oldGroup.childCount !== newGroup.childCount) return true;
  if (oldGroup.childCount === 0) return false;
  if (transactionStaysInTextblock(transaction)) return false;
  const clampOld = (p) => Math.max(1, Math.min(p, Math.max(1, transaction.before.content.size - 1)));
  const clampNew = (p) => Math.max(1, Math.min(p, Math.max(1, transaction.doc.content.size - 1)));
  const blockIndexAt = (doc, pos, count) => {
    const $p = doc.resolve(pos);
    if ($p.depth < 1) return -1;
    return Math.min(count - 1, Math.max(0, $p.index(1)));
  };
  let structural = false;
  const checkRange = (toOld, toNew, oFrom, oTo, nFrom, nTo) => {
    if (structural) return;
    const oStart = blockIndexAt(transaction.before, clampOld(toOld.invert().map(oFrom, -1)), oldGroup.childCount);
    const oEnd = blockIndexAt(transaction.before, clampOld(toOld.invert().map(oTo, 1)), oldGroup.childCount);
    const nStart = blockIndexAt(transaction.doc, clampNew(toNew.map(nFrom, -1)), newGroup.childCount);
    const nEnd = blockIndexAt(transaction.doc, clampNew(toNew.map(nTo, 1)), newGroup.childCount);
    if (oStart < 0 || oEnd < 0 || nStart < 0 || nEnd < 0 || oStart !== nStart || oEnd !== nEnd) {
      structural = true;
      return;
    }
    for (let idx = oStart; idx <= oEnd && idx < oldGroup.childCount; idx++) {
      const a = oldGroup.child(idx);
      const b = newGroup.child(idx);
      if (a === b) continue;
      const ab = a.firstChild;
      const bb = b.firstChild;
      if (a.attrs.id !== b.attrs.id || ab?.type.name !== bb?.type.name || ab?.attrs?.level !== bb?.attrs?.level) {
        structural = true;
        return;
      }
    }
  };
  for (let i = 0; i < transaction.mapping.maps.length && !structural; i++) {
    const map = transaction.mapping.maps[i];
    const toOld = transaction.mapping.slice(0, i);
    const toNew = transaction.mapping.slice(i + 1);
    let stepMapped = false;
    map.forEach((oFrom, oTo, nFrom, nTo) => {
      stepMapped = true;
      checkRange(toOld, toNew, oFrom, oTo, nFrom, nTo);
    });
    if (!stepMapped) {
      const step = transaction.steps[i];
      if (typeof step?.pos === "number") {
        if (step.pos <= 0) return true;
        const docBeforeStep = transaction.docs[i];
        const node = docBeforeStep?.nodeAt(step.pos);
        const end = node ? step.pos + Math.max(1, node.nodeSize - 1) : step.pos;
        checkRange(toOld, toNew, step.pos, end, step.pos, end);
      } else if (typeof step?.from === "number" && typeof step?.to === "number") {
        checkRange(toOld, toNew, step.from, step.to, step.from, step.to);
      } else {
        return true;
      }
    }
  }
  return structural;
}
function formatOpportunityExcerpt(doc, blockId, hintPos) {
  if (!blockId) return void 0;
  if (hintPos !== void 0 && hintPos >= 0 && hintPos <= doc.content.size) {
    const $p = doc.resolve(hintPos);
    for (let d = $p.depth; d >= 1; d--) {
      const n = $p.node(d);
      if (n.type.name === "blockContainer" && String(n.attrs?.id ?? "") === blockId) {
        return analyzeBlockContainer(n).excerpt || void 0;
      }
    }
  }
  const group = doc.firstChild;
  if (group && group.type.name === "blockGroup") {
    for (let i = 0; i < group.childCount; i++) {
      const child = group.child(i);
      if (child.type.name === "blockContainer" && String(child.attrs?.id ?? "") === blockId) {
        return analyzeBlockContainer(child).excerpt || void 0;
      }
    }
  }
  return void 0;
}
function detectSelectionFormatOpportunity(state) {
  const { selection, doc } = state;
  if (selection.empty) return null;
  const { from, to } = selection;
  if (from >= to) return null;
  const matched = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "blockContainer") return;
    const body = node.firstChild;
    if (!body || !FORMATABLE_TEXT_KINDS.has(body.type.name)) return false;
    if (body.attrs?.isToggleable) return false;
    if (typeof node.attrs.id !== "string" || !node.attrs.id) return false;
    const contentStart = pos + 2;
    const contentEnd = contentStart + body.content.size;
    const selStart = Math.max(from, contentStart);
    const selEnd = Math.min(to, contentEnd);
    if (selStart >= selEnd) return false;
    const { text, plain } = extractBodyText(body);
    if (!plain || !text.replaceAll("\uFFFC", "").trim()) return false;
    const relStart = selStart - contentStart;
    const relEnd = selEnd - contentStart;
    const selectedText = text.slice(relStart, relEnd);
    if (!selectedText.replaceAll("\uFFFC", "").trim()) return false;
    matched.push({
      id: node.attrs.id,
      fullText: text,
      contentSize: body.content.size,
      relStart,
      relEnd,
      selectedText
    });
    return false;
  });
  if (!matched.length) return null;
  const isPartialBlock = matched.length === 1 && (matched[0].relStart > 0 || matched[0].relEnd < matched[0].contentSize);
  const selectedLength = matched.reduce((sum, item) => sum + item.selectedText.length, 0);
  return {
    from,
    to,
    blockIds: matched.map((item) => item.id),
    isPartialBlock,
    selectedLength,
    label: "Auto-format"
  };
}
function detectExecutableSelectionFormat(state) {
  const opportunity = detectSelectionFormatOpportunity(state);
  if (!opportunity) {
    return { eligible: false, reason: "Nothing to format", opportunity: null };
  }
  const wanted = new Set(opportunity.blockIds);
  let hasParagraph = false;
  state.doc.descendants((node) => {
    if (hasParagraph) return false;
    if (node.type.name === "blockContainer" && typeof node.attrs.id === "string" && wanted.has(node.attrs.id)) {
      if (node.firstChild?.type.name === "paragraph") hasParagraph = true;
      return false;
    }
    return true;
  });
  if (!hasParagraph) {
    return { eligible: false, reason: "Selection is already formatted", opportunity };
  }
  return { eligible: true, reason: "", opportunity };
}
export {
  detectExecutableSelectionFormat,
  detectFormatOpportunities,
  detectSelectionFormatOpportunity,
  formatOpportunityExcerpt,
  hasStructuralBlockChange,
  updateFormatOpportunities
};
