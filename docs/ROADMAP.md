# Roadmap

Ideas in the order of their use. None is promised, and none has a date.

1. **Check on real devices:** Safari and Chrome on phones, a Chinese and a Japanese input method, a screen reader in a long note.
2. **Buttons for single hunks inside the note.** The engine has everything for them. It needs a design and a second app that uses it.
3. **Smaller `./engine` and `./sync`.**
4. **Leave out parts of one large block,** such as a table with thousands of rows.

Not planned: a CRDT, a hosted server, accounts, a model of its own. Shared cursors, a search bar and a ready IndexedDB storage stay in the app: `NoteAnchor`, `findNoteText` and three storage calls are enough to build them. File storage and text recognition stay there too: `uploadFile` and operations take their results. Operations for rows and columns of a table, and sources for single changes of a proposal, wait for a second app that needs them.
