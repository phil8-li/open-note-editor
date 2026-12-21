import { type UseVoiceNoteController, type UseVoiceNoteOptions } from "./use-voice-note.ts";
import type { NoteEditorProps } from "./note-editor.tsx";
type RuntimeProps = Pick<NoteEditorProps, "voice" | "voiceCapture" | "dictation" | "formatVoice"> & {
    options: UseVoiceNoteOptions;
    publish: (controller: UseVoiceNoteController) => void;
};
declare const _default: import("react").NamedExoticComponent<RuntimeProps>;
export default _default;
