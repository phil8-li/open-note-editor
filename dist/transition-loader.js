// src/transition-loader.ts
var engines = {};
var pending = {};
var ink;
var siriWave;
var buildInertEditorShell;
async function loadEngine(style) {
  switch (style) {
    case "siri-wave": {
      const engine = await import("./siri-wave-transition.js");
      siriWave = engine;
      engines[style] = ({ siriWaveHandoff, ...options }) => engine.runSiriWaveTransform({ ...options, handoff: siriWaveHandoff });
      break;
    }
    case "gemini":
      engines[style] = (await import("./gemini-transition.js")).runGeminiTransform;
      break;
    case "ink":
      ink = await import("./ink-transition.js");
      engines[style] = ink.runInkTransform;
      break;
    case "blueprint":
      engines[style] = (await import("./blueprint-transition.js")).runBlueprintTransform;
      break;
  }
}
function loadTransition(style) {
  return pending[style] ??= Promise.all([loadEngine(style), import("./inert-editor-shell.js")]).then(([, shell]) => {
    buildInertEditorShell = shell.buildInertEditorShell;
  }).catch(() => {
    delete pending[style];
  });
}
function transitionReady(style) {
  return Boolean(engines[style] && buildInertEditorShell);
}
function runLoadedTransition(style, options) {
  const run = engines[style];
  if (!run) throw new Error(`Transition not loaded: ${style}`);
  return run(options);
}
export {
  buildInertEditorShell,
  ink,
  loadTransition,
  runLoadedTransition,
  siriWave,
  transitionReady
};
