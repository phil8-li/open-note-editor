import type { DictationProvider } from "./voice.ts"

type BrowserResult = ArrayLike<{ transcript: string }>
type BrowserRecognition = {
  processLocally?: boolean
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: { results: ArrayLike<BrowserResult> }) => void) | null
  onend: (() => void) | null
  onerror: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}
type BrowserSpeechWindow = Window & {
  SpeechRecognition?: new () => BrowserRecognition
  webkitSpeechRecognition?: new () => BrowserRecognition
}

export function browserDictation({
  language,
  processing,
}: { language?: string; processing: "on-device" | "browser-managed" }): DictationProvider | undefined {
  if (typeof window === "undefined") return
  const browser = window as BrowserSpeechWindow
  const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
  if (!Recognition || (processing === "on-device" && !("processLocally" in Recognition.prototype))) return
  return ({ onTranscript, onEnd, onError }) => {
    const recognition = new Recognition()
    if (processing === "on-device") recognition.processLocally = true
    recognition.lang = language ?? navigator.language
    recognition.continuous = true
    recognition.interimResults = true
    const detach = () => {
      recognition.onresult = null
      recognition.onend = null
      recognition.onerror = null
    }
    recognition.onresult = ({ results }) => {
      onTranscript(Array.from(results, result => result[0]?.transcript ?? "").join(""))
    }
    recognition.onend = () => { detach(); onEnd() }
    recognition.onerror = () => { detach(); onError() }
    try { recognition.start() } catch (error) { detach(); throw error }
    return {
      stop: () => recognition.stop(),
      abort: () => { detach(); recognition.abort() },
    }
  }
}
