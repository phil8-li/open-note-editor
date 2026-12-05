import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import { formatNoteDocument, noteFormatSources, readNoteFormatPlan, readNoteFormatSources } from "./auto-format.js";
export function createNoteFormatTransaction(state, snapshot, input, newId = () => crypto.randomUUID()) {
    if (!state.doc.eq(snapshot))
        throw new Error("The note changed. Request a new format.");
    const plan = readNoteFormatPlan(input, readNoteFormatSources(noteFormatSources(snapshot)));
    const result = formatNoteDocument(snapshot, plan, newId);
    result.check();
    if (result.eq(snapshot))
        return null;
    const transaction = closeHistory(state.tr).replaceWith(0, snapshot.content.size, result.content);
    const anchor = Math.min(state.selection.from, transaction.doc.content.size);
    return transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor)));
}
