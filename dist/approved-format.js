// src/approved-format.ts
import { nodeToBlock } from "@blocknote/core";
import { closeHistory } from "@tiptap/pm/history";
import { Fragment } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import {
  formatNoteBlockPartialSelection,
  formatNoteBlockSegments,
  noteFormatSources,
  noteSelectionFormatSources,
  readNoteFormatPlan,
  readNoteFormatSources
} from "./auto-format.js";
import { defaultBlockId, locateBlocks } from "./block-actions.js";
import { decodeNoteBlock } from "./engine/document.js";
import {
  applyApprovedNoteProposal,
  createNoteProposal,
  extendNoteProposal,
  finishNoteProposal
} from "./engine/proposals.js";
import {
  createNoteFormatTransaction,
  createScopedNoteFormatTransaction,
  createSelectionNoteFormatTransaction
} from "./transactions.js";
function blockIdsIn(node, ids = /* @__PURE__ */ new Set()) {
  if (node.attrs.id) ids.add(node.attrs.id);
  node.descendants((child) => {
    if (child.attrs.id) ids.add(child.attrs.id);
    return !child.isTextblock;
  });
  return ids;
}
function onlyBlocks(doc, keep) {
  const group = doc.firstChild;
  return doc.copy(Fragment.from(group.copy(Fragment.from(group.children.filter((block) => [...blockIdsIn(block)].some(keep))))));
}
function createApprovedNoteFormat(state, read, input, { blockIds, range } = {}) {
  if (state.doc.eq(read)) {
    const direct = range ? createSelectionNoteFormatTransaction(state, read, range, input) : blockIds ? createScopedNoteFormatTransaction(state, read, blockIds, input) : { transaction: createNoteFormatTransaction(state, read, input), sourceBlockIds: [], resultBlockIds: [] };
    return direct?.transaction ? { ...direct, transaction: direct.transaction, left: [] } : null;
  }
  const target = range ? noteSelectionFormatSources(read, range.from, range.to) : { sources: noteFormatSources(read, blockIds && { blockIds }), isPartialBlock: false };
  if (!target.sources.length) return null;
  const plan = readNoteFormatPlan(input, readNoteFormatSources(target.sources));
  const readNodes = new Map(locateBlocks(read, plan.blocks.map((block) => block.id)).map(({ id, node }) => [id, node]));
  const edits = plan.blocks.flatMap(({ id, segments }) => {
    const node = readNodes.get(id), body = node.firstChild, [first] = segments;
    const part = target.isPartialBlock ? { relStart: target.relStart, relEnd: target.relEnd } : target.partialBlocks?.[id];
    if (!part) {
      const nodes2 = formatNoteBlockSegments(state.schema, node, segments, defaultBlockId);
      return nodes2.length === 1 && nodes2[0].eq(node) ? [] : [{ id, node, nodes: nodes2, last: nodes2.length - 1 }];
    }
    if (segments.length === 1 && !first.headingBefore && first.kind === body.type.name && (first.level ?? body.attrs.level) === body.attrs.level) return [];
    const { nodes, lastFormattedIndex } = formatNoteBlockPartialSelection(state.schema, node, part.relStart, part.relEnd, segments, defaultBlockId);
    return [{ id, node, nodes, last: lastFormattedIndex }];
  });
  if (!edits.length) return null;
  const planned = new Set(edits.flatMap((edit) => [...blockIdsIn(edit.node)])), known = blockIdsIn(read);
  const before = onlyBlocks(read, (id) => planned.has(id)), after = onlyBlocks(state.doc, (id) => planned.has(id) || !known.has(id));
  const proposal = extendNoteProposal(createNoteProposal({ id: defaultBlockId(), author: { kind: "agent", id: "format" } }), before, edits.map((edit) => ({
    type: "replace",
    id: edit.id,
    blocks: edit.nodes.map((node) => decodeNoteBlock(nodeToBlock(node, read)))
    // eslint-disable-line @typescript-eslint/no-explicit-any
  })));
  const { outcomes } = applyApprovedNoteProposal(EditorState.create({ doc: after }), before, finishNoteProposal(proposal));
  const now = new Map(locateBlocks(state.doc, edits.map((edit) => edit.id)).map((found) => [found.id, found]));
  const left = [];
  const ready = edits.flatMap((edit, index) => {
    const outcome = outcomes[index], found = now.get(edit.id);
    if (outcome.outcome === "applied" || outcome.outcome === "moved") {
      if (found?.node.eq(edit.node)) return [{ ...edit, from: found.pos, to: found.pos + found.node.nodeSize }];
      outcome.outcome = "changed";
    }
    left.push(outcome);
    return [];
  });
  const caret = ready.at(-1);
  if (!caret) throw new Error("The note changed. Request a new format.");
  const runs = [];
  for (const { from, to, nodes } of ready.toSorted((a, b) => a.from - b.from)) {
    for (const node of nodes) node.check();
    const run = runs.at(-1);
    if (run?.to !== from) runs.push({ from, to, nodes: [...nodes] });
    else {
      run.to = to;
      run.nodes.push(...nodes);
    }
  }
  const transaction = closeHistory(state.tr);
  for (const { from, to, nodes } of runs.reverse()) transaction.replaceWith(from, to, nodes);
  const size = (nodes) => nodes.reduce((sum, node) => sum + node.nodeSize, 0);
  const end = ready.reduce((pos, { from, to, nodes }) => from < caret.from ? pos + size(nodes) - (to - from) : pos, caret.from) + size(caret.nodes.slice(0, caret.last + 1)) - 1;
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(end), -1));
  return {
    transaction,
    sourceBlockIds: ready.map((edit) => edit.id),
    resultBlockIds: ready.flatMap((edit) => edit.nodes.map((node) => String(node.attrs.id))),
    left
  };
}
function leftBlocksMessage(left) {
  const count = (outcome, one, many) => {
    const n = left.filter((item) => item.outcome === outcome).length;
    return n ? ` ${n} ${n === 1 ? one : many}` : "";
  };
  return "Note formatted." + count("changed", "block changed while formatting and was left as it is.", "blocks changed while formatting and were left as they are.") + count("duplicate", "block has a copy and was left as it is.", "blocks have a copy and were left as they are.") + count("deleted", "block was deleted before the format.", "blocks were deleted before the format.");
}
export {
  createApprovedNoteFormat,
  leftBlocksMessage
};
