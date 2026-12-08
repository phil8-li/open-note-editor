"use client";
import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { BlockNoteEditor, docToBlocks } from "@blocknote/core";
import { NoteEditorSurface, useCreateNoteEditor } from "./surface.js";
import { Button } from "@phil8-li/open-design-system/react";
import { SparklesIcon } from "@phil8-li/open-icon-library/react";
import { closeHistory } from "@tiptap/pm/history";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { noteFormatSources, readNoteFormatPlan, readNoteFormatSources } from "./auto-format.js";
import { createNoteFormatTransaction, createNoteTranscriptTransaction } from "./transactions.js";
import { VoiceDraft } from "./voice-draft.js";
const subscribe = () => () => { };
const clientSnapshot = () => true;
const serverSnapshot = () => false;
export function NoteEditor(props) {
    const mounted = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot);
    return _jsx("section", { className: "one-editor", "data-editor-phase": mounted ? "ready" : "loading", "aria-label": props.label ?? "Note", children: mounted ? _jsx(EditorSession, { ...props }, props.noteId) : _jsxs(_Fragment, { children: [(props.editable !== false && (props.requestFormat || props.dictation)) && _jsxs("div", { className: "one-toolbar", children: [props.dictation && _jsx(Button, { type: "button", variant: "ghost", disabled: true, children: "Start dictation" }), props.requestFormat && _jsx(Button, { type: "button", variant: "secondary", disabled: true, children: "Format with AI" })] }), _jsxs("div", { className: "one-body one-loading", role: "status", "aria-label": "Loading note", children: [_jsx("span", {}), _jsx("span", {}), _jsx("span", {})] })] }) });
}
function EditorSession({ label = "Note", initialBlocks, initialMarkdown, editable = true, theme = "light", onChange, requestFormat, dictation, }) {
    const [seed] = useState(() => initialMarkdown === undefined ? initialBlocks
        : BlockNoteEditor.create().tryParseMarkdownToBlocks(initialMarkdown));
    const editor = useCreateNoteEditor({
        initialContent: seed?.length ? seed : undefined,
        domAttributes: { editor: { "aria-label": label + " body" } },
    });
    const lastDocument = useRef(editor.prosemirrorState.doc);
    const reportChange = () => {
        // Tiptap also emits updates when the host changes edit permissions.
        const document = editor.prosemirrorState.doc;
        const previous = lastDocument.current;
        lastDocument.current = document;
        if (editable && editor.isEditable && onChange && !document.eq(previous)) {
            onChange({ blocks: editor.document, markdown: editor.blocksToMarkdownLossy() });
        }
    };
    const [phase, setPhase] = useState({ kind: "idle" });
    const [notice, setNotice] = useState(null);
    const noticeTimer = useRef(undefined);
    const pending = useRef(null);
    const formatButton = useRef(null);
    useEffect(() => () => clearTimeout(noticeTimer.current), []);
    useEffect(() => () => {
        pending.current?.abort();
        pending.current = null;
    }, [editor]);
    useEffect(() => {
        if (editable && requestFormat)
            return;
        pending.current?.abort();
        pending.current = null;
        setPhase({ kind: "idle" });
        setNotice(current => current?.source === "format" ? null : current);
    }, [editable, requestFormat]);
    const announce = (message, source = "format") => {
        clearTimeout(noticeTimer.current);
        setNotice({ source, message });
        noticeTimer.current = setTimeout(() => setNotice(null), 4500);
    };
    const request = async () => {
        if (!editable || !editor.isEditable || !requestFormat || pending.current)
            return;
        const original = editor.prosemirrorState.doc;
        const input = noteFormatSources(original);
        if (!input.length) {
            announce("Add text to format.");
            return;
        }
        const controller = new AbortController();
        pending.current = controller;
        setPhase({ kind: "requesting" });
        announce("Checking format.");
        try {
            const sources = readNoteFormatSources(input);
            const result = await requestFormat(sources, controller.signal);
            if (controller.signal.aborted || pending.current !== controller)
                return;
            const plan = readNoteFormatPlan(result, sources);
            const candidate = createNoteFormatTransaction(editor.prosemirrorState, original, plan);
            if (!candidate) {
                announce("The note is already formatted.");
                setPhase({ kind: "idle" });
                return;
            }
            setPhase({ kind: "review", original, plan, preview: docToBlocks(candidate.doc) });
            announce("Format ready for review.");
        }
        catch {
            if (controller.signal.aborted || pending.current !== controller)
                return;
            announce(editor.prosemirrorState.doc.eq(original)
                ? "Could not check the format. Try again."
                : "The note changed. Request a new format.");
            setPhase({ kind: "idle" });
        }
        finally {
            if (pending.current === controller)
                pending.current = null;
        }
    };
    const dismiss = () => {
        pending.current?.abort();
        pending.current = null;
        setPhase({ kind: "idle" });
        requestAnimationFrame(() => formatButton.current?.focus());
    };
    const apply = () => {
        if (phase.kind !== "review" || !editable || !editor.isEditable)
            return;
        const view = editor.prosemirrorView;
        try {
            const transaction = createNoteFormatTransaction(view.state, phase.original, phase.plan);
            if (transaction) {
                view.dispatch(transaction);
                view.dispatch(closeHistory(view.state.tr));
            }
        }
        catch {
            announce("The note changed. Request a new format.");
            dismiss();
            return;
        }
        setPhase({ kind: "idle" });
        requestAnimationFrame(() => {
            if (editor.domElement?.isConnected)
                editor.focus();
        });
        announce("Format applied. Use Undo to restore the previous layout.");
    };
    const insert = (text) => {
        if (!editable || !editor.isEditable)
            return;
        const view = editor.prosemirrorView;
        const transaction = createNoteTranscriptTransaction(view.state, text);
        if (!transaction)
            return;
        view.dispatch(transaction);
        view.dispatch(closeHistory(view.state.tr));
        editor.focus();
    };
    return _jsxs(_Fragment, { children: [editable && (requestFormat || dictation) && _jsxs("div", { className: "one-toolbar", children: [dictation && _jsx(VoiceDraft, { capture: dictation, onInsert: insert, announce: message => announce(message, "dictation") }), requestFormat && _jsxs("div", { className: "one-actions", "data-format-phase": phase.kind, children: [_jsxs(Button, { type: "button", ref: formatButton, variant: "secondary", onClick: () => { void request(); }, disabled: phase.kind !== "idle", "aria-busy": phase.kind === "requesting", children: [_jsx(SparklesIcon, { size: 16 }), "Format with AI"] }), phase.kind === "requesting" && _jsx(Button, { type: "button", variant: "ghost", onClick: () => {
                                    dismiss();
                                    announce("Formatting cancelled.");
                                }, children: "Cancel" })] })] }), _jsx("div", { className: "one-body", children: _jsx(NoteEditorSurface, { editor: editor, editable: editable, theme: theme, className: "one-note", onChange: reportChange }) }), phase.kind === "review" && editable && requestFormat &&
                _jsx(FormatReview, { blocks: phase.preview, theme: theme, onApply: apply, onDismiss: dismiss }), _jsx("output", { className: "one-status", role: "status", children: notice?.message })] });
}
function FormatReview({ blocks, theme, onApply, onDismiss }) {
    const editor = useCreateNoteEditor({ initialContent: blocks });
    const dialog = useRef(null);
    useEffect(() => { dialog.current?.showModal(); }, []);
    return _jsxs("dialog", { ref: dialog, className: "one-review", "aria-label": "Review format", onCancel: event => { event.preventDefault(); onDismiss(); }, children: [_jsx("header", { children: _jsx("h2", { children: "Review format" }) }), _jsx("div", { className: "one-preview", children: _jsx(NoteEditorSurface, { editor: editor, editable: false, theme: theme, className: "one-note", formattingToolbar: false, slashMenu: false, sideMenu: false }) }), _jsxs("footer", { className: "one-actions", children: [_jsx(Button, { type: "button", variant: "ghost", onClick: onDismiss, autoFocus: true, children: "Cancel" }), _jsx(Button, { type: "button", onClick: onApply, children: "Apply format" })] })] });
}
