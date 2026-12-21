# Open Note Editor handoff

The /table-layout export offers pure column counting, width planning, nested table lookup and an optional DOM measurement helper. It understands colspan and uses the content box.

## Start here

Read [requirements](REQUIREMENTS.md) and [architecture](ARCHITECTURE.md). Exercise `fitNoteTableColumns(content, availableWidth)` before changing the implementation.

An editor fits a merged-cell table into a narrow panel, undoes the operation and reopens it without losing marks or block IDs.

## Next change

Check merged spans, duplicate table IDs, widths outside 24–2000 CSS pixels and disconnected panels. Reject a stale formatting proposal without changing the document.

See [the roadmap](ROADMAP.md) and [verification steps](TESTING.md). Record the commit, operating system, exact command and any unverified case when handing work to the next maintainer. Pass only public, reproducible examples between projects.

## Related library

[Open Local Voice Runtime](https://github.com/phil8-li/open-local-voice-runtime) — Keep capture independent of the editor document and undo history.
