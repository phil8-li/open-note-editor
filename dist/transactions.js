// src/transactions.ts
import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import {
  formatNoteBlockPartialSelection,
  formatNoteBlockSegments,
  formatNoteDocument,
  noteFormatSources,
  noteSelectionFormatSources,
  readNoteFormatPlan,
  readNoteFormatSources
} from "./auto-format.js";
var VOICE_HISTORY_META_KEY = "openNoteEditorVoice";
var VoiceAnchorStaleError = class extends Error {
  code = "anchor-stale";
  blockId;
  constructor(blockId, message = "The original insertion block was deleted. Select a new place in the note and try again.") {
    super(message);
    this.name = "VoiceAnchorStaleError";
    this.blockId = blockId;
  }
};
function findEnclosingBlockContainer(doc, pos) {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  let targetPos = -1;
  let targetNode = null;
  for (let d = $pos.depth; d >= 1; d--) {
    const n = $pos.node(d);
    if (n.type.name === "blockContainer") {
      if (targetNode === null || n.firstChild?.type.name === "table") {
        targetPos = $pos.before(d);
        targetNode = n;
      }
      if (n.firstChild?.type.name === "table") break;
    }
  }
  if (!targetNode || targetPos < 0) return null;
  const blockId = typeof targetNode.attrs?.id === "string" ? targetNode.attrs.id : "";
  if (!blockId) return null;
  return { blockPos: targetPos, node: targetNode, blockId };
}
function findBlockContainerById(doc, blockId, hintPos) {
  if (!blockId) return null;
  if (hintPos !== void 0 && hintPos >= 0 && hintPos <= doc.content.size) {
    const hinted = findEnclosingBlockContainer(doc, hintPos);
    if (hinted && hinted.blockId === blockId) {
      return { blockPos: hinted.blockPos, node: hinted.node };
    }
  }
  let found = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (node.type.name === "blockContainer" && String(node.attrs?.id ?? "") === blockId) {
      found = { blockPos: pos, node };
      return false;
    }
    return true;
  });
  return found;
}
function captureVoiceInsertionAnchor(state) {
  const found = findEnclosingBlockContainer(state.doc, state.selection.$from.pos);
  if (!found) return null;
  const relativeOffset = Math.max(0, state.selection.$from.pos - (found.blockPos + 2));
  return {
    blockId: found.blockId,
    relativeOffset,
    pos: state.selection.$from.pos,
    valid: true
  };
}
function mapVoiceInsertionAnchor(anchor, tr) {
  if (!anchor) return null;
  if (!anchor.valid) return anchor;
  if (!tr.docChanged) return anchor;
  const mappedPos = Math.min(Math.max(0, tr.mapping.map(anchor.pos, 1)), tr.doc.content.size);
  const located = findBlockContainerById(tr.doc, anchor.blockId, mappedPos);
  if (!located) {
    return { ...anchor, pos: mappedPos, valid: false };
  }
  const body = located.node.firstChild;
  const maxRel = body ? body.content.size : 0;
  const clampedRel = Math.min(anchor.relativeOffset, maxRel);
  const nextPos = Math.min(located.blockPos + 2 + clampedRel, tr.doc.content.size);
  return {
    blockId: anchor.blockId,
    relativeOffset: clampedRel,
    pos: nextPos,
    valid: true
  };
}
function resolveVoiceInsertionAnchor(doc, anchor) {
  if (!anchor) return { status: "none" };
  if (!anchor.valid) return { status: "stale", blockId: anchor.blockId };
  const located = findBlockContainerById(doc, anchor.blockId, anchor.pos);
  if (!located) return { status: "stale", blockId: anchor.blockId };
  const body = located.node.firstChild;
  const maxRel = body ? body.content.size : 0;
  const pos = Math.min(located.blockPos + 2 + Math.min(anchor.relativeOffset, maxRel), located.blockPos + located.node.nodeSize - 1);
  return { status: "resolved", blockId: anchor.blockId, blockPos: located.blockPos, node: located.node, pos };
}
function finalizeCollabHistoryBoundary(view, collab) {
  try {
    if (collab?.isolateAfter) collab.isolateAfter(view);
    else view.dispatch(closeHistory(view.state.tr));
  } catch {
  }
}
function dispatchWithCollabIsolation(view, transaction, collab) {
  const docBefore = view.state.doc;
  const tx = collab?.isolateBefore ? collab.isolateBefore(transaction) : transaction;
  view.dispatch(tx);
  const docAfter = view.state.doc;
  if (docAfter === docBefore) {
    return { applied: false, docAfter };
  }
  finalizeCollabHistoryBoundary(view, collab);
  return { applied: true, docAfter };
}
function findAppliedBlockIds(doc, blockIds, hintPos) {
  if (!blockIds.length) return [];
  const wanted = new Set(blockIds.filter(Boolean));
  if (!wanted.size) return [];
  const found = /* @__PURE__ */ new Set();
  if (hintPos !== void 0 && hintPos >= 0 && hintPos <= doc.content.size) {
    const $pos = doc.resolve(hintPos);
    for (let d = $pos.depth; d >= 1; d--) {
      const parent = $pos.node(d);
      if (parent.type.name === "blockGroup") {
        const idx = Math.min($pos.index(d), Math.max(0, parent.childCount - 1));
        const span = Math.max(wanted.size + 4, 8);
        const start = Math.max(0, idx - span);
        const end = Math.min(parent.childCount - 1, idx + span);
        for (let i = start; i <= end; i++) {
          const child = parent.child(i);
          if (child.type.name === "blockContainer") {
            const id = String(child.attrs?.id ?? "");
            if (wanted.has(id)) found.add(id);
          }
        }
        break;
      }
    }
  }
  if (found.size < wanted.size) {
    doc.descendants((node) => {
      if (found.size >= wanted.size) return false;
      if (node.type.name === "blockContainer") {
        const id = String(node.attrs?.id ?? "");
        if (wanted.has(id)) found.add(id);
      }
      return true;
    });
  }
  return blockIds.filter((id) => found.has(id));
}
function applyMinimalBlockGroupDiff(transaction, snapshot, result) {
  const oldGroup = snapshot.firstChild;
  const newGroup = result.firstChild;
  if (!oldGroup || !newGroup || oldGroup.type !== newGroup.type || !oldGroup.sameMarkup(newGroup)) {
    transaction.replaceWith(0, snapshot.content.size, result.content);
    return;
  }
  const oldCount = oldGroup.childCount;
  const newCount = newGroup.childCount;
  let prefix = 0;
  while (prefix < oldCount && prefix < newCount && oldGroup.child(prefix).eq(newGroup.child(prefix))) {
    prefix++;
  }
  let oldEnd = oldCount;
  let newEnd = newCount;
  while (oldEnd > prefix && newEnd > prefix && oldGroup.child(oldEnd - 1).eq(newGroup.child(newEnd - 1))) {
    oldEnd--;
    newEnd--;
  }
  const oldOffsets = new Array(oldCount + 1);
  let pos = 1;
  for (let i = 0; i < oldCount; i++) {
    oldOffsets[i] = pos;
    pos += oldGroup.child(i).nodeSize;
  }
  oldOffsets[oldCount] = pos;
  const newIndexById = /* @__PURE__ */ new Map();
  for (let j = prefix; j < newEnd; j++) {
    const child = newGroup.child(j);
    const id = child.type.name === "blockContainer" && typeof child.attrs.id === "string" ? child.attrs.id : "";
    if (id && !newIndexById.has(id)) newIndexById.set(id, j);
  }
  const anchors = [];
  let lastNew = prefix - 1;
  for (let i = prefix; i < oldEnd; i++) {
    const oldChild = oldGroup.child(i);
    const id = oldChild.type.name === "blockContainer" && typeof oldChild.attrs.id === "string" ? oldChild.attrs.id : "";
    if (!id) continue;
    const j = newIndexById.get(id);
    if (j !== void 0 && j > lastNew && oldChild.eq(newGroup.child(j))) {
      anchors.push({ oldIdx: i, newIdx: j });
      lastNew = j;
    }
  }
  anchors.push({ oldIdx: oldEnd, newIdx: newEnd });
  const runs = [];
  let curOld = prefix;
  let curNew = prefix;
  for (const anchor of anchors) {
    if (curOld < anchor.oldIdx || curNew < anchor.newIdx) {
      const nodes = [];
      for (let j = curNew; j < anchor.newIdx; j++) nodes.push(newGroup.child(j));
      runs.push({ from: oldOffsets[curOld], to: oldOffsets[anchor.oldIdx], nodes });
    }
    curOld = anchor.oldIdx + 1;
    curNew = anchor.newIdx + 1;
  }
  for (let r = runs.length - 1; r >= 0; r--) {
    const run = runs[r];
    transaction.replaceWith(run.from, run.to, run.nodes);
  }
}
function createNoteFormatTransaction(state, snapshot, input, newId = defaultBlockId) {
  if (!state.doc.eq(snapshot)) throw new Error("The note changed. Request a new format.");
  const plan = readNoteFormatPlan(input, readNoteFormatSources(noteFormatSources(snapshot)));
  const result = formatNoteDocument(snapshot, plan, newId);
  result.check();
  if (result.eq(snapshot)) return null;
  const transaction = closeHistory(state.tr);
  applyMinimalBlockGroupDiff(transaction, snapshot, result);
  const anchor = Math.min(state.selection.from, transaction.doc.content.size);
  return transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor)));
}
function findTopLevelBlockEnd(doc, blockId) {
  const group = doc.firstChild;
  if (!group) return null;
  let foundEnd = null;
  group.forEach((child, offset) => {
    if (child.type.name === "blockContainer" && String(child.attrs.id) === blockId) {
      foundEnd = 1 + offset + child.nodeSize - 1;
    }
  });
  return foundEnd;
}
function createScopedNoteFormatTransaction(state, snapshot, blockIds, input, newId = defaultBlockId) {
  if (!state.doc.eq(snapshot)) throw new Error("The note changed. Request a new format.");
  const group = snapshot.firstChild;
  if (group?.type !== snapshot.type.schema.nodes.blockGroup) {
    throw new Error("Expected a block note document.");
  }
  const sources = readNoteFormatSources(noteFormatSources(snapshot, { blockIds }));
  const plan = readNoteFormatPlan(input, sources);
  const changes = new Map(plan.blocks.map((block) => [block.id, block.segments]));
  const runs = [];
  const sourceBlockIds = [];
  const resultBlockIds = [];
  let activeRun = null;
  group.forEach((child, offset) => {
    const pos = 1 + offset;
    const end = pos + child.nodeSize;
    const id = child.type.name === "blockContainer" && typeof child.attrs.id === "string" ? child.attrs.id : "";
    const segments = id ? changes.get(id) : void 0;
    if (!segments) {
      activeRun = null;
      return;
    }
    const formatted = formatNoteBlockSegments(snapshot.type.schema, child, segments, newId);
    sourceBlockIds.push(id);
    for (const node of formatted) resultBlockIds.push(String(node.attrs.id));
    if (activeRun && activeRun.to === pos) {
      activeRun.to = end;
      activeRun.originalNodes.push(child);
      activeRun.replacementNodes.push(...formatted);
    } else {
      activeRun = {
        from: pos,
        to: end,
        originalNodes: [child],
        replacementNodes: formatted
      };
      runs.push(activeRun);
    }
  });
  if (!runs.length) return null;
  const changedRuns = runs.filter(
    (run) => run.originalNodes.length !== run.replacementNodes.length || run.replacementNodes.some((node, index) => !node.eq(run.originalNodes[index]))
  );
  if (!changedRuns.length) return null;
  const transaction = closeHistory(state.tr);
  for (const run of [...changedRuns].reverse()) {
    transaction.replaceWith(run.from, run.to, run.replacementNodes);
  }
  transaction.doc.check();
  if (transaction.doc.eq(snapshot)) return null;
  const lastId = resultBlockIds[resultBlockIds.length - 1];
  const lastEnd = lastId ? findTopLevelBlockEnd(transaction.doc, lastId) : null;
  const anchor = Math.min(lastEnd ?? state.selection.from, transaction.doc.content.size);
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor), -1));
  return { transaction, sourceBlockIds, resultBlockIds };
}
function createSelectionNoteFormatTransaction(state, snapshot, fromOrRange, toOrInput, inputOrNewId, maybeNewId) {
  const from = typeof fromOrRange === "number" ? fromOrRange : fromOrRange.from;
  const to = typeof fromOrRange === "number" ? toOrInput : fromOrRange.to;
  const input = typeof fromOrRange === "number" ? inputOrNewId : toOrInput;
  const newId = typeof fromOrRange === "number" ? maybeNewId ?? defaultBlockId : inputOrNewId ?? defaultBlockId;
  if (!state.doc.eq(snapshot)) throw new Error("The note changed. Request a new format.");
  const selection = noteSelectionFormatSources(snapshot, from, to);
  if (!selection.sources.length) return null;
  if (!selection.isPartialBlock && !selection.partialBlocks) {
    return createScopedNoteFormatTransaction(
      state,
      snapshot,
      selection.sources.map((source) => source.id),
      input,
      newId
    );
  }
  if (!selection.isPartialBlock && selection.partialBlocks) {
    const plan2 = readNoteFormatPlan(input, readNoteFormatSources(selection.sources));
    const segmentsById = new Map(plan2.blocks.map((block) => [block.id, block.segments]));
    const edits = [];
    snapshot.descendants((node, pos) => {
      if (node.type.name !== "blockContainer") return true;
      const id = typeof node.attrs.id === "string" ? node.attrs.id : "";
      const segments2 = id ? segmentsById.get(id) : void 0;
      if (!segments2) return true;
      const pBounds = selection.partialBlocks[id];
      if (pBounds) {
        const body2 = node.firstChild;
        if (segments2.length === 1 && !segments2[0].headingBefore && segments2[0].kind === body2.type.name && (segments2[0].kind !== "heading" || segments2[0].level === body2.attrs.level)) {
          return false;
        }
        const { nodes: nodes2, lastFormattedIndex: lastFormattedIndex2 } = formatNoteBlockPartialSelection(
          snapshot.type.schema,
          node,
          pBounds.relStart,
          pBounds.relEnd,
          segments2,
          newId
        );
        const lastFormattedNode = nodes2[lastFormattedIndex2] ?? nodes2[nodes2.length - 1];
        edits.push({
          from: pos,
          to: pos + node.nodeSize,
          original: node,
          replacement: nodes2,
          lastFormattedId: String(lastFormattedNode?.attrs.id ?? id)
        });
      } else {
        const nodes2 = formatNoteBlockSegments(snapshot.type.schema, node, segments2, newId);
        edits.push({
          from: pos,
          to: pos + node.nodeSize,
          original: node,
          replacement: nodes2,
          lastFormattedId: String(nodes2[nodes2.length - 1]?.attrs.id ?? id)
        });
      }
      return false;
    });
    const changed = edits.filter(
      (e) => e.replacement.length !== 1 || !e.replacement[0].eq(e.original)
    );
    if (!changed.length) return null;
    const transaction2 = closeHistory(state.tr);
    for (const edit of [...changed].sort((a, b) => b.from - a.from)) {
      transaction2.replaceWith(edit.from, edit.to, edit.replacement);
    }
    transaction2.doc.check();
    if (transaction2.doc.eq(snapshot)) return null;
    const resultBlockIds = edits.flatMap((e) => e.replacement.map((n) => String(n.attrs.id)));
    const lastId = edits[edits.length - 1]?.lastFormattedId;
    const lastEnd = lastId ? findTopLevelBlockEnd(transaction2.doc, lastId) : null;
    const anchor2 = Math.min(lastEnd ?? state.selection.from, transaction2.doc.content.size);
    transaction2.setSelection(TextSelection.near(transaction2.doc.resolve(anchor2), -1));
    return {
      transaction: transaction2,
      sourceBlockIds: selection.sources.map((s) => s.id),
      resultBlockIds
    };
  }
  const plan = readNoteFormatPlan(input, readNoteFormatSources(selection.sources));
  const group = snapshot.firstChild;
  if (group?.type !== snapshot.type.schema.nodes.blockGroup) {
    throw new Error("Expected a block note document.");
  }
  let blockPos = -1;
  let blockNode = null;
  group.forEach((child, offset) => {
    if (child.type.name === "blockContainer" && String(child.attrs.id) === selection.blockId) {
      blockPos = 1 + offset;
      blockNode = child;
    }
  });
  if (!blockNode || blockPos < 0) return null;
  const targetBlock = blockNode;
  const body = targetBlock.firstChild;
  const segments = plan.blocks[0].segments;
  if (segments.length === 1 && !segments[0].headingBefore && segments[0].kind === body.type.name && (segments[0].kind !== "heading" || segments[0].level === body.attrs.level)) {
    return null;
  }
  const { nodes, lastFormattedIndex } = formatNoteBlockPartialSelection(
    snapshot.type.schema,
    targetBlock,
    selection.relStart,
    selection.relEnd,
    segments,
    newId
  );
  if (nodes.length === 1 && nodes[0].eq(targetBlock)) return null;
  const transaction = closeHistory(state.tr).replaceWith(blockPos, blockPos + targetBlock.nodeSize, nodes);
  transaction.doc.check();
  if (transaction.doc.eq(snapshot)) return null;
  const endOfLastFormatted = blockPos + totalSize(nodes.slice(0, lastFormattedIndex + 1)) - 1;
  const anchor = Math.min(endOfLastFormatted, transaction.doc.content.size);
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor), -1));
  return {
    transaction,
    sourceBlockIds: [selection.blockId],
    resultBlockIds: nodes.map((node) => String(node.attrs.id))
  };
}
function createNoteTranscriptTransaction(state, text, newId = () => crypto.randomUUID()) {
  const transcript = text.trim();
  if (!transcript) return null;
  const { schema, doc } = state;
  const group = doc.firstChild;
  if (group?.type !== schema.nodes.blockGroup) throw new Error("Expected a block note document.");
  const blocks = transcript.split(/\r?\n/u).map((line) => schema.nodes.blockContainer.createChecked(
    { id: newId() },
    schema.nodes.paragraph.createChecked(null, line ? schema.text(line) : void 0)
  ));
  const transaction = closeHistory(state.tr).setMeta(VOICE_HISTORY_META_KEY, { kind: "transcript" }).insert(group.nodeSize - 1, blocks);
  return transaction.setSelection(TextSelection.near(transaction.doc.resolve(group.nodeSize + blocks.reduce((size, block) => size + block.nodeSize, 0) - 1), -1));
}
function defaultBlockId() {
  const random = globalThis.crypto;
  if (random && typeof random.randomUUID === "function") return random.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
function attrsFor(type, wanted) {
  const declared = type.spec.attrs ?? {};
  const entries = Object.entries(wanted).filter(([name]) => name in declared);
  return entries.length ? Object.fromEntries(entries) : null;
}
function inlineContent(schema, text) {
  const lines = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu, "").split(/\r?\n/u);
  const hardBreak = schema.nodes.hardBreak;
  if (!hardBreak) {
    const flat = lines.join(" ").trim();
    return flat ? [schema.text(flat)] : [];
  }
  const content = [];
  lines.forEach((line, index) => {
    if (index > 0) content.push(hardBreak.create());
    if (line) content.push(schema.text(line));
  });
  return content;
}
function voiceBlockNode(schema, block, id) {
  const { nodes } = schema;
  const pick = (...names) => names.map((name) => nodes[name]).find(Boolean) ?? nodes.paragraph;
  let type;
  let wanted = {};
  switch (block.type) {
    case "heading":
      type = pick("heading");
      if (type === nodes.heading) wanted = { level: block.level === 3 ? 3 : 2, isToggleable: false };
      break;
    case "checkListItem":
      type = pick("checkListItem", "bulletListItem");
      if (type === nodes.checkListItem) wanted = { checked: Boolean(block.checked) };
      break;
    case "numberedListItem":
      type = pick("numberedListItem");
      break;
    case "bulletListItem":
      type = pick("bulletListItem");
      break;
    case "quote":
      type = pick("quote");
      break;
    default:
      type = nodes.paragraph;
  }
  const body = type.createChecked(attrsFor(type, wanted), inlineContent(schema, block.text));
  return nodes.blockContainer.createChecked({ id }, body);
}
function voiceNodes(schema, replacement, newId) {
  if (typeof replacement === "string") {
    return replacement.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).map((text) => voiceBlockNode(schema, { id: "", type: "paragraph", text }, newId()));
  }
  return (replacement ?? []).filter((block) => block && typeof block.text === "string" && block.text.trim()).map((block) => voiceBlockNode(schema, block, newId()));
}
function isEmptyParagraph(node) {
  return Boolean(node && node.type.name === "blockContainer" && node.childCount === 1 && node.firstChild?.type.name === "paragraph" && node.firstChild.content.size === 0);
}
var totalSize = (nodes) => nodes.reduce((size, node) => size + node.nodeSize, 0);
function createVoiceBlocksTransaction(state, blocks, newId = defaultBlockId) {
  const { schema, doc } = state;
  const group = doc.firstChild;
  if (group?.type !== schema.nodes.blockGroup) throw new Error("Expected a block note document.");
  const nodes = voiceNodes(schema, blocks, newId);
  if (!nodes.length) return null;
  const end = group.nodeSize - 1;
  const from = isEmptyParagraph(group.lastChild) ? end - group.lastChild.nodeSize : end;
  const transaction = closeHistory(state.tr).setMeta(VOICE_HISTORY_META_KEY, { kind: "insert" }).replaceWith(from, end, nodes);
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(from + totalSize(nodes) - 1), -1));
  return { transaction, insertedBlockIds: nodes.map((node) => String(node.attrs.id)) };
}
var createStructuredVoiceBlocksTransaction = createVoiceBlocksTransaction;
function createVoiceInsertAtAnchorTransaction(state, blocks, anchorPos, newId = defaultBlockId) {
  const { schema, doc } = state;
  const group = doc.firstChild;
  if (group?.type !== schema.nodes.blockGroup) return createVoiceBlocksTransaction(state, blocks, newId);
  const nodes = voiceNodes(schema, blocks, newId);
  if (!nodes.length) return null;
  let targetPos = -1;
  let targetNode = null;
  let anchorBlockId;
  if (anchorPos && typeof anchorPos === "object") {
    const resolved = resolveVoiceInsertionAnchor(doc, anchorPos);
    if (resolved.status === "stale") {
      throw new VoiceAnchorStaleError(resolved.blockId);
    }
    if (resolved.status === "resolved") {
      targetPos = resolved.blockPos;
      targetNode = resolved.node;
      anchorBlockId = resolved.blockId;
    }
  } else {
    if (anchorPos === null || anchorPos === void 0 || anchorPos < 0 || anchorPos > doc.content.size) {
      return createVoiceBlocksTransaction(state, blocks, newId);
    }
    const $pos = doc.resolve(anchorPos);
    for (let d = $pos.depth; d >= 1; d--) {
      const n = $pos.node(d);
      if (n.type.name === "blockContainer") {
        if (targetNode === null || n.firstChild?.type.name === "table") {
          targetPos = $pos.before(d);
          targetNode = n;
        }
        if (n.firstChild?.type.name === "table") break;
      }
    }
  }
  if (!targetNode || targetPos < 0) {
    return createVoiceBlocksTransaction(state, blocks, newId);
  }
  let from;
  let to;
  if (isEmptyParagraph(targetNode)) {
    from = targetPos;
    to = targetPos + targetNode.nodeSize;
  } else {
    from = targetPos + targetNode.nodeSize;
    to = from;
  }
  const transaction = closeHistory(state.tr).setMeta(VOICE_HISTORY_META_KEY, { kind: "insert", ...anchorBlockId ? { anchorBlockId } : {} }).replaceWith(from, to, nodes);
  const endPos = Math.min(from + totalSize(nodes) - 1, transaction.doc.content.size);
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(endPos), -1));
  return { transaction, insertedBlockIds: nodes.map((node) => String(node.attrs.id)) };
}
function createVoiceReplaceBlocksTransaction(state, blockIds, replacement, newId = defaultBlockId) {
  const { schema, doc } = state;
  const container = schema.nodes.blockContainer;
  const ids = new Set(blockIds ?? []);
  if (!container || !ids.size) return null;
  const matches = [];
  doc.descendants((node, pos) => {
    if (node.type !== container) return true;
    if (ids.has(String(node.attrs.id))) {
      matches.push({ pos, node });
      return false;
    }
    return true;
  });
  if (!matches.length) return null;
  const nodes = voiceNodes(schema, replacement, newId);
  if (!nodes.length) return null;
  const kept = [];
  const keepChildren = (node) => {
    const nested = node.childCount > 1 ? node.child(1) : null;
    nested?.forEach((child) => {
      if (child.type === container && ids.has(String(child.attrs.id))) keepChildren(child);
      else kept.push(child);
    });
  };
  matches.forEach((match) => keepChildren(match.node));
  const transaction = closeHistory(state.tr).setMeta(VOICE_HISTORY_META_KEY, { kind: "replace" });
  const at = matches[0].pos;
  transaction.insert(at, [...nodes, ...kept]);
  for (const match of [...matches].reverse()) {
    const from = transaction.mapping.map(match.pos);
    const to = transaction.mapping.map(match.pos + match.node.nodeSize);
    const $from = transaction.doc.resolve(from);
    if ($from.depth > 1 && $from.parent.childCount === 1) transaction.delete($from.before(), $from.after());
    else transaction.delete(from, to);
  }
  const end = at + totalSize(nodes);
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(Math.min(end - 1, transaction.doc.content.size)), -1));
  return { transaction, insertedBlockIds: nodes.map((node) => String(node.attrs.id)) };
}
export {
  VOICE_HISTORY_META_KEY,
  VoiceAnchorStaleError,
  captureVoiceInsertionAnchor,
  createNoteFormatTransaction,
  createNoteTranscriptTransaction,
  createScopedNoteFormatTransaction,
  createSelectionNoteFormatTransaction,
  createStructuredVoiceBlocksTransaction,
  createVoiceBlocksTransaction,
  createVoiceInsertAtAnchorTransaction,
  createVoiceReplaceBlocksTransaction,
  dispatchWithCollabIsolation,
  finalizeCollabHistoryBoundary,
  findAppliedBlockIds,
  mapVoiceInsertionAnchor,
  resolveVoiceInsertionAnchor
};
