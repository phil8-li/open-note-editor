# Verification

Run from the repository root with Node 24. Use a virtual environment for Python. Apple builds require Xcode and XcodeGen. See [setup instructions](../README.md) for additional prerequisites.

```sh
npm ci
npm run build
npm test
npm run build:demo
```

## Acceptance scenario

An editor fits a merged-cell table into a narrow panel, undoes the operation and reopens it without losing marks or block IDs.

Check merged spans, duplicate table IDs, widths outside 24–2000 CSS pixels and disconnected panels. Reject a stale formatting proposal without changing the document.

## Distribution check

Run `npm pack --dry-run`, inspect the file list, then install the actual archive outside this checkout. Check `fitNoteTableColumns(content, availableWidth)` through the public export. Verify the example without parent dependencies. Record skips separately from successful checks. For repositories with tracked dist output compare a fresh build to the checked-in files.
