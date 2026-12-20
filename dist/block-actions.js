/**
 * Pure helpers for the Block Actions menu and keyboard model (one-design/SPEC.md §2, §7).
 * Kept React- and DOM-free so every eligibility, targeting, cloning and undo-boundary rule
 * can be unit-tested directly against ProseMirror documents.
 */
import { closeHistory } from "@tiptap/pm/history";
import { Fragment } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import { formatShortcut, isApplePlatform, NOTE_BLOCK_TYPES } from "./editor-ui.js";
const TURN_INTO_COMPATIBLE_TYPES = new Set([
    "paragraph",
    "heading",
    "bulletListItem",
    "numberedListItem",
    "checkListItem",
    "quote",
    "toggleListItem",
    "codeBlock",
]);
/** The 10 catalog entries rendered in the 5×2 Turn-into icon grid, in canonical catalog order. */
export const TURN_INTO_BLOCK_TYPES = NOTE_BLOCK_TYPES.filter(entry => entry.turnInto);
export function defaultBlockId() {
    const random = globalThis.crypto;
    if (random && typeof random.randomUUID === "function")
        return random.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
/**
 * When the editor selection spans multiple blocks that include `anchorBlock`, all of them are
 * acted on together; otherwise the action applies to `anchorBlock` alone.
 */
export function resolveTargetBlocks(anchorBlock, selectionBlocks) {
    if (selectionBlocks && selectionBlocks.length > 1 && selectionBlocks.some(block => block.id === anchorBlock.id)) {
        return [...selectionBlocks];
    }
    return [anchorBlock];
}
export function isTurnIntoMatch(entry, block) {
    if (entry.block.type !== block.type)
        return false;
    if (entry.block.type === "heading") {
        return block.props?.level === entry.block.props?.level && !block.props?.isToggleable;
    }
    return true;
}
export function canTurnIntoBlock(block) {
    return TURN_INTO_COMPATIBLE_TYPES.has(block.type);
}
export function canTurnIntoBlocks(blocks) {
    return blocks.length > 0 && blocks.every(canTurnIntoBlock);
}
export function turnIntoUpdateFor(entry) {
    if (entry.block.type === "heading") {
        return {
            type: "heading",
            props: { ...(entry.block.props ?? {}), isToggleable: false },
        };
    }
    return {
        type: entry.block.type,
        ...(entry.block.props ? { props: { ...entry.block.props } } : {}),
    };
}
export function hasAlignmentProp(block) {
    return Boolean(block.props && "textAlignment" in block.props);
}
export function anyBlockHasAlignment(blocks) {
    return blocks.some(hasAlignmentProp);
}
/**
 * Alignment active flags for the Align submenu. "Justify (note default)" is pressed when the
 * block stores `textAlignment === "left"` while the note-level justification mode is active.
 */
export function resolveAlignmentState(blocks, noteTextJustify) {
    const aligned = blocks.filter(hasAlignmentProp);
    if (!aligned.length)
        return null;
    const first = String(aligned[0].props?.textAlignment ?? "left");
    const uniform = aligned.every(block => String(block.props?.textAlignment ?? "left") === first);
    if (!uniform) {
        return { justify: false, left: false, center: false, right: false };
    }
    return {
        justify: (first === "left" && noteTextJustify !== "left") || first === "justify",
        left: first === "left" && noteTextJustify === "left",
        center: first === "center",
        right: first === "right",
    };
}
export function findBlockOpportunity(opportunities, targetBlockIds) {
    if (!opportunities.length || !targetBlockIds.length)
        return null;
    const targets = new Set(targetBlockIds);
    let best = null;
    for (const opportunity of opportunities) {
        if (!opportunity.blockIds.some(id => targets.has(id)))
            continue;
        if (!best || opportunity.priority > best.priority)
            best = opportunity;
    }
    return best;
}
export function formatDeleteLabel(count) {
    return count > 1 ? `Delete ${count} blocks` : "Delete";
}
export function formatTurnIntoTooltip(entry, apple = isApplePlatform()) {
    const hint = entry.shortcut ? formatShortcut(entry.shortcut, apple) : entry.markdown;
    return {
        title: entry.title,
        ...(hint ? { hint } : {}),
        label: hint ? `${entry.title} (${hint})` : entry.title,
    };
}
function isBlockNode(node) {
    return node.type.name === "blockContainer" || node.type.isInGroup("bnBlock");
}
export function findBlockInDoc(doc, blockId) {
    if (!blockId)
        return null;
    let found = null;
    doc.descendants((node, pos) => {
        if (found)
            return false;
        if (isBlockNode(node) && node.attrs.id === blockId) {
            found = { id: blockId, node, pos, $pos: doc.resolve(pos) };
            return false;
        }
        return true;
    });
    return found;
}
function locateTargetsTopMost(doc, targetBlockIds) {
    const wanted = new Set(targetBlockIds);
    if (!wanted.size)
        return [];
    const matches = [];
    doc.descendants((node, pos) => {
        if (isBlockNode(node) && typeof node.attrs.id === "string" && wanted.has(node.attrs.id)) {
            matches.push({ id: node.attrs.id, node, pos, $pos: doc.resolve(pos) });
            // Stop descending so nested children of a selected parent are not duplicated/counted separately.
            return false;
        }
        return true;
    });
    return matches;
}
/** Deep-clones a ProseMirror `blockContainer` (or `bnBlock`) node, assigning fresh IDs at every level. */
export function clonePmBlockWithFreshIds(node, newId = defaultBlockId) {
    const cloneContent = (fragment) => {
        const children = [];
        fragment.forEach(child => {
            if (child.isText) {
                children.push(child);
            }
            else if (isBlockNode(child)) {
                children.push(clonePmBlockWithFreshIds(child, newId));
            }
            else {
                children.push(child.copy(cloneContent(child.content)));
            }
        });
        return Fragment.from(children);
    };
    const attrs = isBlockNode(node) ? { ...node.attrs, id: newId() } : node.attrs;
    return node.type.create(attrs, cloneContent(node.content), node.marks);
}
/** Recursively clones a BlockNote `Block`/`PartialBlock` tree, replacing every block `id` with a fresh ID. */
export function clonePartialBlockWithFreshIds(block, newId = defaultBlockId) {
    return {
        ...block,
        id: newId(),
        ...(Array.isArray(block.children)
            ? { children: block.children.map(child => clonePartialBlockWithFreshIds(child, newId)) }
            : {}),
    };
}
function selectionAtBlockEnd(doc, blockPos, blockNode) {
    const body = blockNode.firstChild;
    if (!body)
        return Selection.near(doc.resolve(blockPos + 1));
    if (body.type.spec.content === "") {
        return NodeSelection.create(doc, blockPos + 1);
    }
    if (body.isTextblock) {
        // blockContainer(1) + body(1) + body.content.size = end inside body.
        return TextSelection.create(doc, blockPos + 1 + body.nodeSize - 1);
    }
    // Tables or other compound bodies: place cursor at the end inside the body.
    return TextSelection.near(doc.resolve(blockPos + 1 + body.nodeSize - 1), -1);
}
/**
 * Duplicates the target block(s) immediately after the last target block in one atomic
 * `closeHistory` transaction, giving every duplicated block and nested child a fresh ID.
 */
export function createDuplicateBlocksTransaction(state, targetBlockIds, newId = defaultBlockId) {
    const matches = locateTargetsTopMost(state.doc, targetBlockIds);
    if (!matches.length)
        return null;
    const clones = matches.map(match => clonePmBlockWithFreshIds(match.node, newId));
    const lastMatch = matches[matches.length - 1];
    const insertPos = lastMatch.pos + lastMatch.node.nodeSize;
    const tr = closeHistory(state.tr).insert(insertPos, clones);
    tr.doc.check();
    let lastClonePos = insertPos;
    for (let i = 0; i < clones.length - 1; i++) {
        lastClonePos += clones[i].nodeSize;
    }
    const lastClone = clones[clones.length - 1];
    tr.setSelection(selectionAtBlockEnd(tr.doc, lastClonePos, lastClone));
    return {
        transaction: tr,
        duplicatedIds: clones.map(clone => String(clone.attrs.id)),
    };
}
export function canNestBlocksInDoc(doc, targetBlockIds) {
    const matches = locateTargetsTopMost(doc, targetBlockIds);
    if (!matches.length)
        return false;
    const first = matches[0];
    const last = matches[matches.length - 1];
    const $from = doc.resolve(first.pos + 1);
    const $to = doc.resolve(last.pos + last.node.nodeSize - 1);
    const range = $from.blockRange($to, node => node.childCount > 0 && (node.type.name === "blockGroup" || node.type.name === "column"));
    if (!range || range.startIndex === 0)
        return false;
    const nodeBefore = range.parent.child(range.startIndex - 1);
    return nodeBefore.type.name === "blockContainer";
}
export function canUnnestBlocksInDoc(doc, targetBlockIds) {
    const matches = locateTargetsTopMost(doc, targetBlockIds);
    if (!matches.length)
        return false;
    const first = matches[0];
    const last = matches[matches.length - 1];
    const $from = doc.resolve(first.pos + 1);
    const $to = doc.resolve(last.pos + last.node.nodeSize - 1);
    const range = $from.blockRange($to, node => node.childCount > 0 && (node.type.name === "blockGroup" || node.type.name === "column"));
    if (!range || range.depth < 1)
        return false;
    return range.$from.node(range.depth - 1).type.name === "blockContainer";
}
function parentBlockOf(located) {
    const { $pos } = located;
    if ($pos.depth <= 1)
        return null;
    for (let d = $pos.depth - 1; d >= 1; d--) {
        const ancestor = $pos.node(d);
        if (isBlockNode(ancestor) && typeof ancestor.attrs.id === "string") {
            return {
                id: ancestor.attrs.id,
                node: ancestor,
                pos: $pos.before(d),
                $pos: $pos.doc.resolve($pos.before(d)),
            };
        }
    }
    return null;
}
function canPlaceAbove(doc, block) {
    const prev = block.$pos.nodeBefore;
    const parent = parentBlockOf(block);
    if (!prev) {
        if (!parent)
            return false;
        const grandParent = parentBlockOf(parent);
        if (!grandParent || grandParent.node.type.name !== "columnList")
            return true;
        return canPlaceAbove(doc, parent);
    }
    if (parent && parent.node.type.name === "columnList") {
        return canPlaceAbove(doc, isBlockNode(prev)
            ? { id: String(prev.attrs.id ?? ""), node: prev, pos: block.pos - prev.nodeSize, $pos: doc.resolve(block.pos - prev.nodeSize) }
            : parent);
    }
    return true;
}
function canPlaceBelow(doc, block) {
    const afterPos = block.pos + block.node.nodeSize;
    const next = doc.resolve(afterPos).nodeAfter;
    const parent = parentBlockOf(block);
    if (!next) {
        if (!parent)
            return false;
        const grandParent = parentBlockOf(parent);
        if (!grandParent || grandParent.node.type.name !== "columnList")
            return true;
        return canPlaceBelow(doc, parent);
    }
    if (parent && parent.node.type.name === "columnList") {
        return canPlaceBelow(doc, isBlockNode(next)
            ? { id: String(next.attrs.id ?? ""), node: next, pos: afterPos, $pos: doc.resolve(afterPos) }
            : parent);
    }
    return true;
}
export function canMoveBlocksUpInDoc(doc, targetBlockIds) {
    const matches = locateTargetsTopMost(doc, targetBlockIds);
    if (!matches.length)
        return false;
    return canPlaceAbove(doc, matches[0]);
}
export function canMoveBlocksDownInDoc(doc, targetBlockIds) {
    const matches = locateTargetsTopMost(doc, targetBlockIds);
    if (!matches.length)
        return false;
    return canPlaceBelow(doc, matches[matches.length - 1]);
}
/**
 * Toggles `checked` on every `checkListItem` in `targetBlockIds` within a single transaction,
 * preserving the current selection. Returns null if none of the targets is a `checkListItem`.
 */
export function toggleCheckItemsTransaction(state, targetBlockIds) {
    const targets = new Set(targetBlockIds);
    if (!targets.size)
        return null;
    const tr = state.tr;
    let changed = false;
    state.doc.descendants((node, pos) => {
        if (node.type.name !== "blockContainer")
            return true;
        const id = typeof node.attrs.id === "string" ? node.attrs.id : "";
        if (!targets.has(id))
            return true;
        const body = node.firstChild;
        if (body?.type.name === "checkListItem") {
            tr.setNodeAttribute(pos + 1, "checked", !body.attrs.checked);
            changed = true;
        }
        return false;
    });
    return changed ? tr : null;
}
/**
 * Picks a surviving block ID to receive the caret after deleting `targetBlockIds`.
 */
export function findDeletionFallbackBlockId(doc, targetBlockIds) {
    const matches = locateTargetsTopMost(doc, targetBlockIds);
    if (!matches.length)
        return null;
    const deleted = new Set(targetBlockIds);
    const last = matches[matches.length - 1];
    const nextSibling = doc.resolve(last.pos + last.node.nodeSize).nodeAfter;
    if (nextSibling && isBlockNode(nextSibling) && typeof nextSibling.attrs.id === "string" && !deleted.has(nextSibling.attrs.id)) {
        return nextSibling.attrs.id;
    }
    const first = matches[0];
    const prevSibling = first.$pos.nodeBefore;
    if (prevSibling && isBlockNode(prevSibling) && typeof prevSibling.attrs.id === "string" && !deleted.has(prevSibling.attrs.id)) {
        return prevSibling.attrs.id;
    }
    const parent = parentBlockOf(first);
    if (parent && !deleted.has(parent.id))
        return parent.id;
    let fallback = null;
    doc.descendants(node => {
        if (fallback)
            return false;
        if (isBlockNode(node)) {
            const id = typeof node.attrs.id === "string" ? node.attrs.id : "";
            if (deleted.has(id))
                return false;
            if (id) {
                fallback = id;
                return false;
            }
        }
        return true;
    });
    return fallback;
}
