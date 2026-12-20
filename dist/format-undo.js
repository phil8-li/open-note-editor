/**
 * Format Undo safety (one-design/SPEC.md §0 F3): the one-click format Undo action and chip stay
 * valid only while the live document equals the exact post-format snapshot recorded at commit.
 * Any subsequent document edit dismisses the chip and prevents `undoFormat()` from silently
 * reverting the user's newer edit instead of the formatting pass.
 */
/**
 * Returns true when `currentDoc` still matches the exact `postFormatDoc` snapshot recorded when
 * the format transaction committed.
 */
export function isFormatUndoEligible(postFormatDoc, currentDoc) {
    if (!postFormatDoc || !currentDoc)
        return false;
    return currentDoc.eq(postFormatDoc);
}
/**
 * Reconciles the stored post-format snapshot against a newly observed document revision. Once the
 * document diverges, the snapshot clears so later edits cannot re-arm `undoFormat()`.
 */
export function reconcileFormatUndoDoc(postFormatDoc, currentDoc) {
    if (!postFormatDoc)
        return { postFormatDoc: null, invalidated: false };
    if (isFormatUndoEligible(postFormatDoc, currentDoc)) {
        return { postFormatDoc, invalidated: false };
    }
    return { postFormatDoc: null, invalidated: true };
}
