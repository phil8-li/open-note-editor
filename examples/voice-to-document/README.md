# Voice to document

Speech becomes text in a shared note, and no word is lost, repeated or put in the wrong place. A colleague writes in the same note, the network goes away, and the page reloads in the middle of a sentence.

It joins two packages through their public entries: [Open Local Voice Runtime](https://github.com/phil8-li/open-local-voice-runtime) and Open Note Editor (`./engine` and `./sync`). It is an example, not a dependency of them. All content is invented, and nothing leaves your machine.

## Run it

You need Node.js 24 or newer.

```sh
npm ci
npm start
```

Open `http://127.0.0.1:4174/`, press **Start dictation**, and write in the note of the colleague while it runs. **Test a failure** cuts the network, fills the disk, mixes up the events, or reloads the page.

| Command | What it does |
| --- | --- |
| `npm start -- --speed 4` | The same recording, four times as fast |
| `npm start -- --live meeting.wav` | Runs `local-voice-live stream` on a WAV file, at the speed of the speech. Without that command it says so and uses the recorded events |
| `npm test` | Each fault on its own, the page in Chromium, and 300 random schedules. One line for each promise below |
| `npm run stress -- --rounds 10000 --seed 1` | The promises over many random schedules. `--only 17` prints the steps of one |
| `npm run bench` | Times at 10 and 10,000 blocks, and a recording of 8 hours |

The page tests look for a Chromium of Playwright, then for Chrome. Set `CHROME_BIN` for another one. Without one they are skipped.

`fixtures/recording.jsonl` has the events of the real runtime, and `fixtures/journal.jsonl` is its journal. `fixtures/make_recording.py` makes both, with a tone for the audio and an engine that reads from a script.

## How data flows

```text
 WAV or tone ──▶ voice runtime ──▶ lines of JSON ──▶ createLongAudioSession
                      │                                 │ partial        │ final
                      ▼                                 ▼                ▼
                   journal ◀── 3. acknowledge      decoration    1. applyNoteOperations ──▶ the note
                      │                            (preview)        id: recording/segment      │
                      │                                                                        ▼
                      └── after a restart: read it again          2. store: note, cursors, places in one write
                                                                                               │
                                                      server ◀──▶ 4. push and pull of ./sync ◀─┘
```

Read `src/voice-note.mjs` first. It has no page, no network and no disk: the host gives it those, so the tests run the same file.

| File | Content |
| --- | --- |
| `src/voice-note.mjs` | Events in, sentences into the note, one record in the store, sync, undo |
| `src/places.mjs` | A place that follows the edits of other people, and which words of a line are the spoken ones |
| `src/recordings.mjs` | The side of the runtime: recorded events or a WAV file, and the journal |
| `src/page.mjs`, `page.html`, `page.css` | Two editors, the preview, the lists, the switches for the failures |
| `server.mjs` | The page and the server of the note, on the loopback address |

## Who owns which state

| State | Owner | After a restart |
| --- | --- | --- |
| Audio, and which text is final | The runtime. Its journal has each final sentence and each gap | Continues |
| Partial text | The receiver, in memory | Gone. The next partial shows it again |
| The note, and edits that were not sent | The device, in one record. The server has the order of all edits | From the store |
| Which segments are in the note | The cursor of each recording, in the same record. The operation ids of the note follow from it | From the store |
| Where the next sentence goes | The editor state, so it moves with each edit | From the store |
| Gaps, and text without a place | The same record | From the store |
| The caret, and undo of typing | The editor | Gone |

## The rules

- **A sentence is one operation call.** The operation id is `recording/segment`, so a repeat is a duplicate.
- **Store, then acknowledge, then send.** The runtime can delete its journal only after the note is stored. An edit goes to the server only after it is stored, because the server would give a forgotten edit back as the edit of a stranger.
- **The text goes to the caret.** After a pause of 2 seconds, or 600 characters, the next sentence starts a paragraph. Chinese sentences join without a space.
- **The same sentence can be there many times.** A conflict is dropped only when the number of copies in the note proves that nothing is missing.
- **The place follows the text.** It moves with its line, also when someone divides, joins or moves it. When someone deletes the line, the next sentence starts a paragraph after the line before it.
- **Partial text is a decoration.** It is not in the note, the undo history, the store or the sync.

## What must always hold

`npm test` and `npm run stress` print one line for each, with counts.

1. Each final sentence is in the note once, or in a reported conflict with its text. This also counts a sentence that people say many times.
2. Sentences stand in the order of the recording, behind the place where it started.
3. No word that a person typed is lost, except by their own delete.
4. One undo removes one sentence and nothing else, and redo brings it back.
5. After a crash at any step the note is the same as without the crash. The steps: before and after the note changes, the store, the acknowledgement, and the server.
6. A cancelled recording keeps the final sentences and leaves no preview. Each gap is in the list with its time.
7. All devices have the document of the server.

## What each fault does

| Fault | What happens |
| --- | --- |
| An event comes twice | The receiver, the cursor or the operation id ignores it |
| Events come late or in another order | A final waits for the ones before it. The end of the recording waits until all of its segments are there. An end without their number waits for its last sample, or for the journal |
| An event is lost | At the end of the recording the journal fills the hole. When the journal does not have it either, the page says so |
| The page stops at any step | The journal is read again. What the note has already changes nothing. The journal needs only the segments that were not acknowledged |
| The runtime sends an error | The preview goes. After an error that is not recoverable the recording ends with the sentences of the journal |
| The receiver refuses a final: more than 32 KB of text, or a jump in the audio without a gap | Its text is in the list "Text without a place", the missing audio is in the list of gaps, and the recording goes on |
| The device cannot save | Nothing is acknowledged and nothing is sent. The page says it and has a button to try again |
| No network | Sentences wait on the device. The page shows how many changes wait |
| The answer of the server is lost | The same batch goes again, with the same number, also after a restart |
| More text waits than the server takes in one request | It goes in batches of about 1 MB. One step that a person pasted and that is larger than 5 MB is refused, and the page says so |
| Someone deletes the line of a sentence that was not sent | The sentence is in the list "Text without a place", with a button to put it back |
| Cancel in the middle of a sentence | The preview goes at once. Sentences that the runtime confirmed before it heard of the cancel stay. The runtime hears it also when the device cannot save. After a reload, its journal says that the recording was cancelled |
| Two recordings in one note | Each has its own place, cursor and list of gaps |

## Why it does not use two ready parts

**`createNoteSync`** stores the note at its own moments. This example needs the note, the cursors and the places in one write, or a crash between two writes repeats or loses a sentence. So it uses the parts below it, `receiveNoteBatches`, `nextNoteBatch` and `unsentNoteSteps`, which the package has for such a loop. The colleague in the page and in the tests uses `createNoteSync`.

**The undo of the editor** is empty after a restart. When a sentence has no place any more, or cannot be removed without the words of others, it changes nothing and uses up its step. So sentences have their own undo: it removes the words of the sentence, leaves the rest, and works after a restart. Undo of typing is still the one of the editor, in the right order with the sentences.

## What a real host still has to do

- **Record.** This example has no microphone. The runtime never opens one.
- **Know who asks,** and check the right to read and write before each `pull` and `push`.
- **Store the note on a server.** Here it is in memory and new at each start.
- **Protect what is on the device.** The record has the text of the note, and the journal has the transcript. Neither is encrypted.
- **Delete a journal** after its recording is acknowledged to the end. Nothing here deletes it.
- **Allow one open page.** Two tabs with one record are not coordinated.
- **Limit what waits.** `createNoteSync` warns above 10,000 unsent edits. This loop does not.

## Limits

- When a person removes a sentence, and a colleague writes inside it at that moment, the words of the colleague leave the note and are in the list of conflicts. A repeated sentence that a colleague typed can also go away without a conflict, when several people change and move that line at once: 4 words in 10,000 schedules. `npm run stress` counts such words.
- An undo that was not sent yet can come back, when a colleague moves or divides that line at the same moment. The sentence is in the note then, and another undo removes it.
- An undo and a redo of one sentence, while a colleague who has not seen the undo moves or divides its line: the sentence can be there twice then. When only a part of it came back, the redo puts the rest behind it. `npm run stress` counts these words. `npm run stress -- --any-redo` also redoes without a network, where it happens more often.
- A typed word can be there twice after two people changed and moved its line at the same time. `npm run stress` counts those words.
- An undo finds a sentence by its words. When a colleague changed more than half of it, the rest stays. When a colleague divided and moved its line and also wrote in it, the undo can miss the sentence and take an earlier one. `npm run stress` counts how often it finds none.
- An undo of a sentence that had its own paragraph leaves an empty line.
- When colleagues divide and move the line of the speech many times, delete the words around the place, and all that arrives at once, the next sentence can go into a wrong part of that line, or a redo can repeat a sentence. This is rare: in 20,000 schedules from seed 110001 it happened 3 times, and then `npm run stress` ends with an error. No sentence is lost.
- When a sentence comes back in a sync and the same words are also there from someone else, the undo takes the ones in the old line.
- Tested in headless Chromium. Not tested: Firefox, Safari, phones, a real input method, a screen reader, a microphone.
