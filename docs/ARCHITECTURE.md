# Architecture

## Source of truth

Start in src/table-layout.ts, src/core.ts, src/react.ts.

The /table-layout export offers pure column counting, width planning, nested table lookup and an optional DOM measurement helper. It understands colspan and uses the content box.

## Consumer boundary

Storage, edit permission, upload policy and speech consent belong to the host. A valid layout does not grant write access.

## Composition

[Open Local Voice Runtime](https://github.com/phil8-li/open-local-voice-runtime) — Keep capture independent of the editor document and undo history.

Treat the exported contract as the integration point. Keep optional adapters separate from the core. A breaking change needs a migration example and a way to read existing data.
