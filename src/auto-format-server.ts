import { NOTE_AUTO_FORMAT_INSTRUCTIONS, readNoteFormatPlan, readNoteFormatSources } from "./auto-format.ts"

/** Read-only proposal boundary. The caller owns identity, consent and model routing. */
export async function proposeNoteFormat(input: unknown, run: (prompt: string, instructions: string) => Promise<string>) {
  const sources = readNoteFormatSources(input)
  const answer = await run(JSON.stringify({ sources }), NOTE_AUTO_FORMAT_INSTRUCTIONS)
  if (answer.length > 200_000) throw new Error("The format response is too large. Try again.")
  const json = answer.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/u, "$1")
  let value: unknown
  try { value = JSON.parse(json) } catch { throw new Error("The format could not be checked. Try again. Your note has not changed.") }
  return readNoteFormatPlan(value, sources)
}
