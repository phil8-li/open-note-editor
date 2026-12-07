"use client";
import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useId, useRef } from "react";
import { Button } from "@phil8-li/open-design-system/react";
import { useDictationDraft } from "./use-dictation-draft.js";
export function VoiceDraft({ capture, onInsert, announce, }) {
    const draftLabel = useId();
    const transcriptInput = useRef(null);
    const startButton = useRef(null);
    const { phase, start, stop, discard, insert, edit } = useDictationDraft({
        capture, onInsert, announce,
        onReview: hasText => requestAnimationFrame(() => (hasText ? transcriptInput.current : startButton.current)?.focus()),
    });
    return _jsxs("div", { className: "one-voice", "data-voice-phase": phase.kind, children: [_jsxs("div", { className: "one-actions", children: [_jsx(Button, { type: "button", ref: startButton, variant: "ghost", disabled: !capture || phase.kind !== "idle", onClick: start, children: "Start dictation" }), phase.kind === "listening" && _jsx(Button, { type: "button", variant: "secondary", onClick: stop, children: "Stop" })] }), phase.kind !== "idle" && _jsxs("section", { className: "one-draft", "aria-labelledby": draftLabel, children: [_jsx("label", { id: draftLabel, htmlFor: draftLabel + "-text", children: "Transcript" }), _jsx("textarea", { ref: transcriptInput, id: draftLabel + "-text", value: phase.text, readOnly: phase.kind !== "review", onChange: event => edit(event.currentTarget.value), rows: 4 }), _jsxs("div", { className: "one-actions", children: [_jsx(Button, { type: "button", variant: "ghost", onClick: () => {
                                    discard();
                                    requestAnimationFrame(() => startButton.current?.focus());
                                }, children: "Discard" }), phase.kind === "review" && _jsx(Button, { type: "button", disabled: !phase.text.trim(), onClick: insert, children: "Add to note" })] })] })] });
}
