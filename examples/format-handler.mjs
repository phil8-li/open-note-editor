import { proposeNoteFormat, readNoteFormatSources } from "@phil8-li/open-note-editor/core"

/**
 * Server-side example. Authorize the note and its allowed model provider before
 * calling this handler. Pass the incoming request signal to abort work.
 */
export async function formatNoteWithOpenAI(sources, { apiKey, model, signal, fetcher = fetch }) {
  const checked = readNoteFormatSources(sources)
  return proposeNoteFormat(checked, async (prompt, instructions) => {
    const response = await fetcher("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      signal,
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: instructions }, { role: "user", content: prompt }],
        response_format: { type: "json_object" },
      }),
    })
    if (!response.ok) throw new Error("The format service could not finish.")
    const result = await response.json()
    const answer = result.choices?.[0]?.message?.content
    if (typeof answer !== "string") throw new Error("The format service returned no plan.")
    return answer
  })
}
