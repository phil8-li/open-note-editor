export function browserDictation({ language, processing, }) {
    if (typeof window === "undefined")
        return;
    const browser = window;
    const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Recognition || (processing === "on-device" && !("processLocally" in Recognition.prototype)))
        return;
    return ({ onTranscript, onEnd, onError, onStart }) => {
        const recognition = new Recognition();
        if (processing === "on-device")
            recognition.processLocally = true;
        recognition.lang = language ?? navigator.language;
        recognition.continuous = true;
        recognition.interimResults = true;
        let started = false;
        const markStarted = () => {
            if (started)
                return;
            started = true;
            onStart?.();
        };
        const detach = () => {
            recognition.onstart = null;
            recognition.onresult = null;
            recognition.onend = null;
            recognition.onerror = null;
        };
        recognition.onstart = () => markStarted();
        recognition.onresult = ({ results }) => {
            markStarted();
            onTranscript(Array.from(results, result => result[0]?.transcript ?? "").join(""));
        };
        recognition.onend = () => { detach(); onEnd(); };
        recognition.onerror = () => { detach(); onError(); };
        try {
            recognition.start();
        }
        catch (error) {
            detach();
            throw error;
        }
        return {
            stop: () => recognition.stop(),
            abort: () => { detach(); recognition.abort(); },
        };
    };
}
