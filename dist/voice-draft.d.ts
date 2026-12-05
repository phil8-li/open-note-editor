import type { DictationProvider } from "./voice.ts";
export declare function VoiceDraft({ capture, onInsert, announce, }: {
    capture?: DictationProvider;
    onInsert: (draft: string) => void;
    announce: (message: string) => void;
}): import("react").JSX.Element;
