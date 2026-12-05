"use client";
/**
 * Native BlockNote host boundary. A consuming application supplies its schema,
 * extensions, storage callbacks and floating UI through the original props.
 */
export { BlockNoteView as NoteEditorSurface } from "@blocknote/mantine";
export { useCreateBlockNote as useCreateNoteEditor, BlockNoteViewEditor as NoteEditorBody } from "@blocknote/react";
