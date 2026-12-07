# Integration

The editor owns the active document and its history. The host owns note identity, storage, permission checks, uploads, model consent and provider selection. The formatter only receives eligible prose and placeholders for protected inline objects. Code, nested groups, tables and other unsupported structures stay in the native document. Added section labels can contain new wording. Review those labels with the proposal.

## Agent flow

1. Check the agent's read permission and the user's model-sharing policy. Read the note's native document and its revision from the host.
2. Pass `noteFormatSources(snapshot)` to `proposeNoteFormat` with the host's model runner. Keep the proposal with that note ID and revision.
3. After approval, recheck write permission and load current state, then call `createNoteFormatTransaction(state, snapshot, plan)`.
4. Commit the resulting document with the expected revision or dispatch the transaction in an open editor. On conflict, request a new proposal. In a mounted editor using history, dispatch `closeHistory(view.state.tr)` after application to keep the next edit separate.

The formatter validates structure and exact text preservation. The host supplies any factual checks and may present the full proposal to a person before applying it. The example model adapter is a server function. Add authentication, consent and bounded request handling at the host route.

## Command Space adoption

Use the package's headless formatting exports first. Adapt the existing note editor to those exports while keeping the current server consent and account checks. Then adopt the UI with the app's note identity and persistence adapters. Keep project-specific comments, mention resolution, attachments, chart links, and collaboration with the application until equivalent extension seams have been tested. Persist existing rich documents losslessly and use Markdown for import and export. The shared format engine accepts the native schema, so this migration does not require a Markdown round trip.

Import `@phil8-li/open-note-editor/core` for Node.js formatting and validation. This entry supports strict TypeScript with `NodeNext` resolution.

Import `@phil8-li/open-note-editor/react` in the host's client component. It uses the host's BlockNote schema, extensions and styles. For BlockNote 0.54 declarations, use TypeScript's `Bundler` resolution. A `NodeNext` host that uses `skipLibCheck` can also consume this entry. Open Design System and Open Icon Library are optional peers. Install both when using the standalone root editor.

Feed finalized or interim transcripts through the dictation callback. Capture stays local to the draft until the person confirms insertion. A browser-managed recognizer can use a remote recognition service. Have the host disclose processing and choose the adapter that matches the user's consent and platform.
