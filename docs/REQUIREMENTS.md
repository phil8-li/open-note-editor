# Product requirements

## User outcome

An editor fits a merged-cell table into a narrow panel, undoes the operation and reopens it without losing marks or block IDs.

## Acceptance criteria

- **Compatibility** — Check merged spans, duplicate table IDs, widths outside 24–2000 CSS pixels and disconnected panels. Reject a stale formatting proposal without changing the document.
- **Interaction and failure** — Support composition and selection across touch menus and drag. Test delayed save replies after switching documents and revoking edit access.
- **Independent use** — Storage, edit permission, upload policy and speech consent belong to the host. A valid layout does not grant write access.
- **Distribution** — Verify a minimal example from the shipped artifact in a clean directory. Document inputs, outputs, errors and how callers recover.

## Quality target

Provide a long-document benchmark and collaboration examples with conflict handling, preserved unknown blocks and reversible changes.
