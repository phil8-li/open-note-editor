import type { FormatTransitionHandle, FormatTransitionRunOptions, FormatTransitionStyle } from "./format-transition.ts"

// The standalone dispatcher stays synchronous. The editor only needs the active
// canonical engine, and can fetch it while the format request is in flight.
type Options = Omit<FormatTransitionRunOptions, "onPhaseChange">
type Runner = (options: Options) => FormatTransitionHandle
const engines: Partial<Record<FormatTransitionStyle, Runner>> = {}
const pending: Partial<Record<FormatTransitionStyle, Promise<void>>> = {}
export let ink: typeof import("./ink-transition.ts") | undefined
export let siriWave: typeof import("./siri-wave-transition.ts") | undefined
export let buildInertEditorShell: typeof import("./inert-editor-shell.ts").buildInertEditorShell

async function loadEngine(style: FormatTransitionStyle) {
  switch (style) {
    case "siri-wave": {
      const engine = await import("./siri-wave-transition.ts")
      siriWave = engine
      engines[style] = ({ siriWaveHandoff, ...options }) => engine.runSiriWaveTransform({ ...options, handoff: siriWaveHandoff })
      break
    }
    case "gemini":
      engines[style] = (await import("./gemini-transition.ts")).runGeminiTransform
      break
    case "ink":
      ink = await import("./ink-transition.ts")
      engines[style] = ink.runInkTransform
      break
    case "blueprint":
      engines[style] = (await import("./blueprint-transition.ts")).runBlueprintTransform
      break
  }
}

export function loadTransition(style: FormatTransitionStyle): Promise<void> {
  return pending[style] ??= Promise.all([loadEngine(style), import("./inert-editor-shell.ts")])
    .then(([, shell]) => { buildInertEditorShell = shell.buildInertEditorShell })
    .catch(() => {
      // A missing animation chunk must not prevent a user from formatting a note.
      delete pending[style]
    })
}

export function transitionReady(style: FormatTransitionStyle): boolean {
  return Boolean(engines[style] && buildInertEditorShell)
}

export function runLoadedTransition(style: FormatTransitionStyle, options: Options) {
  const run = engines[style]
  if (!run) throw new Error(`Transition not loaded: ${style}`)
  return run(options)
}
