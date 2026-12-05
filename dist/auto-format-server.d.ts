/** Read-only proposal boundary. The caller owns identity, consent and model routing. */
export declare function proposeNoteFormat(input: unknown, run: (prompt: string, instructions: string) => Promise<string>): Promise<import("./auto-format.ts").NoteFormatPlan>;
