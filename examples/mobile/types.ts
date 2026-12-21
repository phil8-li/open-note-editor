/** The demo state the lazily loaded mobile shell needs. Type-only: never pulls code into demo.js. */
import type { ReactNode, RefObject } from "react"
import type { FormatTransitionOrigin, FormatTransitionStyle, NoteEditorFormatHandle, NoteEditorVoiceHandle, TextJustifyMode } from "../../src/index.ts"
import type { DevicePosture } from "../../src/mobile-posture.ts"
import type { Editor } from "./editor-commands.ts"

export type MobileNote = { id: string; title: string; excerpt: string; voiceCount: number }

export type MobileDemoApi = {
  posture: DevicePosture
  notes: readonly MobileNote[]
  activeId: string
  setActive: (id: string) => void
  dark: boolean
  setDark: (dark: boolean) => void
  transition: FormatTransitionStyle
  setTransition: (value: FormatTransitionStyle) => void
  transitionOptions: readonly { value: FormatTransitionStyle; label: string }[]
  alignment: TextJustifyMode
  setAlignment: (value: TextJustifyMode) => void
  alignmentOptions: readonly { value: TextJustifyMode; label: string }[]
  canReplay: boolean
  replay: (origin?: FormatTransitionOrigin) => void
  format: (origin?: FormatTransitionOrigin) => void
  canReset: boolean
  reset: () => void
  samples: readonly { id: string; label: string; text: string }[]
  sampleMode: "stream" | "instant"
  setSampleMode: (mode: "stream" | "instant") => void
  formatter: "model" | "rules"
  setFormatter: (formatter: "model" | "rules") => void
  pickClip: () => void
  health: ReactNode
  voiceHandle: RefObject<NoteEditorVoiceHandle | null>
  formatHandle: RefObject<NoteEditorFormatHandle | null>
  editorRef: RefObject<Editor | null>
  scrollRef: RefObject<HTMLElement | null>
}
