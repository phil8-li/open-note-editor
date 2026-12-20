/** Spread into `useCreateNoteEditor(...)` (creation-time options only). */
export function noteContentOptions({ label }) {
    return {
        domAttributes: { editor: { "aria-label": label + " body" } },
    };
}
/**
 * Live content semantics, called once per render of the editor session (e.g. read-only ARIA on the
 * ProseMirror root, checkbox labelling, narrow-column justification fallback). Stub: no-op.
 */
export function useContentSemantics(_editor, // eslint-disable-line @typescript-eslint/no-explicit-any
_options) { }
