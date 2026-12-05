"use client";
import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@phil8-li/open-design-system/react";
export function VoiceDraft({ capture, onInsert, announce, }) {
    const [phase, setPhase] = useState({ kind: "idle" });
    const active = useRef(null);
    const draftLabel = useId();
    const transcriptInput = useRef(null);
    const startButton = useRef(null);
    useEffect(() => () => {
        const current = active.current;
        active.current = null;
        current?.session?.abort();
    }, []);
    const start = () => {
        if (!capture || active.current)
            return;
        const current = { text: "" };
        active.current = current;
        setPhase({ kind: "listening", text: "" });
        announce("Listening");
        const end = (failed) => {
            if (active.current !== current)
                return;
            active.current = null;
            if (failed)
                current.session?.abort();
            const text = current.text;
            setPhase(text.trim() ? { kind: "review", text } : { kind: "idle" });
            requestAnimationFrame(() => {
                if (text.trim())
                    transcriptInput.current?.focus();
                else
                    startButton.current?.focus();
            });
            announce(failed ? "Dictation stopped. Check microphone access and try again."
                : text.trim() ? "Transcript ready to review." : "No speech detected.");
        };
        try {
            const session = capture({
                onTranscript: text => {
                    if (active.current !== current)
                        return;
                    current.text = text;
                    setPhase(previous => previous.kind === "listening" || previous.kind === "finishing"
                        ? { ...previous, text } : previous);
                },
                onEnd: () => end(false),
                onError: () => end(true),
            });
            if (active.current === current)
                current.session = session;
            else
                session.abort();
        }
        catch {
            end(true);
        }
    };
    const discard = () => {
        const current = active.current;
        active.current = null;
        current?.session?.abort();
        setPhase({ kind: "idle" });
        requestAnimationFrame(() => startButton.current?.focus());
        announce("Transcript discarded.");
    };
    return _jsxs("div", { className: "one-voice", "data-voice-phase": phase.kind, children: [_jsxs("div", { className: "one-actions", children: [_jsx(Button, { type: "button", ref: startButton, variant: "ghost", disabled: !capture || phase.kind !== "idle", onClick: start, children: "Start dictation" }), phase.kind === "listening" && _jsx(Button, { type: "button", variant: "secondary", onClick: () => {
                            const current = active.current;
                            if (!current?.session)
                                return;
                            setPhase({ kind: "finishing", text: current.text });
                            announce("Finishing dictation");
                            try {
                                current.session.stop();
                            }
                            catch {
                                active.current = null;
                                current.session.abort();
                                setPhase(current.text.trim() ? { kind: "review", text: current.text } : { kind: "idle" });
                                announce("Dictation stopped. Check the transcript.");
                            }
                        }, children: "Stop" })] }), phase.kind !== "idle" && _jsxs("section", { className: "one-draft", "aria-labelledby": draftLabel, children: [_jsx("label", { id: draftLabel, htmlFor: draftLabel + "-text", children: "Transcript" }), _jsx("textarea", { ref: transcriptInput, id: draftLabel + "-text", value: phase.text, readOnly: phase.kind !== "review", onChange: event => setPhase({ kind: "review", text: event.currentTarget.value }), rows: 4 }), _jsxs("div", { className: "one-actions", children: [_jsx(Button, { type: "button", variant: "ghost", onClick: discard, children: "Discard" }), phase.kind === "review" && _jsx(Button, { type: "button", disabled: !phase.text.trim(), onClick: () => {
                                    onInsert(phase.text);
                                    setPhase({ kind: "idle" });
                                    announce("Transcript added to the note.");
                                }, children: "Add to note" })] })] })] });
}
