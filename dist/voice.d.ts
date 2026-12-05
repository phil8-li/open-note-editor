export type DictationSession = {
    stop: () => void;
    abort: () => void;
};
export type DictationCallbacks = {
    /** The complete transcript so far, including the current interim words. */
    onTranscript: (text: string) => void;
    onEnd: () => void;
    onError: () => void;
};
export type DictationProvider = (callbacks: DictationCallbacks) => DictationSession;
