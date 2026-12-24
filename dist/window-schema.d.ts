/**
 * The note schema for a windowed editor: numbered lists count only the items that are in the DOM.
 *
 * BlockNote numbers a list with one decoration for each item, and it resolves a document position for each
 * one. Both costs grow with the square of the note. Here the previous siblings give the number.
 */
import { BlockNoteSchema } from "@blocknote/core";
/** Returns `base` with list numbering that reads only the mounted blocks. `base` does not change. Each editor of a base shares it. */
export declare function windowedNoteSchema<Schema extends BlockNoteSchema<any, any, any>>(base: Schema): Schema;
