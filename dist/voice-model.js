// src/voice-model.ts
function shortVoiceModel(model) {
  if (!model) return "";
  const name = model.split("/").at(-1) ?? model;
  return name.replace(/-(?:\d+bit|fp16|bf16|mlx|asr-fp16)$/iu, "") || name;
}
export {
  shortVoiceModel
};
