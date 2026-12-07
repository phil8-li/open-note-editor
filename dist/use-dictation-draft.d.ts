import type { DictationProvider } from "./voice.ts";
type Phase = {
    kind: "idle";
} | {
    kind: "listening" | "finishing" | "review";
    text: string;
};
export declare function useDictationDraft({ capture, onInsert, announce, onReview, }: {
    capture?: DictationProvider;
    onInsert: (draft: string) => void;
    announce: (message: string) => void;
    onReview?: (hasText: boolean) => void;
}): {
    phase: Phase;
    start: () => void;
    stop: () => void;
    discard: () => void;
    insert: () => void;
    edit: (text: string) => void;
};
export {};
