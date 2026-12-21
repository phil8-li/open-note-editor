"use client";

// src/voice-draft.tsx
import { useId, useRef } from "react";
import { Button } from "@phil8-li/open-design-system/react/button";
import { useDictationDraft } from "./use-dictation-draft.js";
import { jsx, jsxs } from "react/jsx-runtime";
function VoiceDraft({
  capture,
  onInsert,
  announce
}) {
  const draftLabel = useId();
  const transcriptInput = useRef(null);
  const startButton = useRef(null);
  const { phase, start, stop, discard, insert, edit } = useDictationDraft({
    capture,
    onInsert,
    announce,
    onReview: (hasText) => requestAnimationFrame(() => (hasText ? transcriptInput.current : startButton.current)?.focus())
  });
  return /* @__PURE__ */ jsxs("div", { className: "one-voice", "data-voice-phase": phase.kind, children: [
    /* @__PURE__ */ jsxs("div", { className: "one-actions", children: [
      /* @__PURE__ */ jsx(Button, { type: "button", ref: startButton, variant: "ghost", disabled: !capture || phase.kind !== "idle", onClick: start, children: "Start dictation" }),
      phase.kind === "listening" && /* @__PURE__ */ jsx(Button, { type: "button", variant: "secondary", onClick: stop, children: "Stop" })
    ] }),
    phase.kind !== "idle" && /* @__PURE__ */ jsxs("section", { className: "one-draft", "aria-labelledby": draftLabel, children: [
      /* @__PURE__ */ jsx("label", { id: draftLabel, htmlFor: draftLabel + "-text", children: "Transcript" }),
      /* @__PURE__ */ jsx(
        "textarea",
        {
          ref: transcriptInput,
          id: draftLabel + "-text",
          value: phase.text,
          readOnly: phase.kind !== "review",
          onChange: (event) => edit(event.currentTarget.value),
          rows: 4
        }
      ),
      /* @__PURE__ */ jsxs("div", { className: "one-actions", children: [
        /* @__PURE__ */ jsx(Button, { type: "button", variant: "ghost", onClick: () => {
          discard();
          requestAnimationFrame(() => startButton.current?.focus());
        }, children: "Discard" }),
        phase.kind === "review" && /* @__PURE__ */ jsx(Button, { type: "button", disabled: !phase.text.trim(), onClick: insert, children: "Add to note" })
      ] })
    ] })
  ] });
}
export {
  VoiceDraft
};
