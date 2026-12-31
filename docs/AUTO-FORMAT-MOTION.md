# Auto Format motion

For the person or agent who builds the Auto Format animations, on the web and in the Swift package.

Auto Format turns plain text into a structured note: short lines become headings, runs of lines become lists. The animation has one job: to show that the same words are still there and have found their form.

Read this page, then `src/transition-style.ts`, `src/content-transform.ts`, `src/siri-wave-transition.ts`, `src/blueprint-transition.ts` and the tests with the same names.

**This is a specification, not a status report.** Numbers marked **(proposal)** are starting points: change them when the films show something better, and write down why. All other numbers are limits. [Known conflicts](#known-conflicts) says where the numbers pull against each other or against today's code, and which side gives way.

## What exists

| Style | Web | Native iOS |
| --- | --- | --- |
| `siri-wave` (default) | 980 ms. One curved wavefront starts at the pressed control. Letters bend by up to 3 px, split slightly into colours, and change from old to new in place. WebGL2, with a DOM fallback | Missing |
| `gemini` | 920 ms. Cool shimmer lines, then the text | Missing, and not planned here |
| `blueprint` | 900 ms. Lines become dotted construction lines, glide to their new places, and resolve into text | Missing |
| `ink` | Missing: this page describes it | Missing: this page describes it |

The Swift package has only `NoteHeadingTransition` and `NoteHeadingGlyphOverlay`: a 560 ms opacity sweep across new headings. With reduced motion, the web styles are a short crossfade.

## The feeling

- **Quick.** It is over before anyone waits for it.
- **Calm.** Only the letters move. No glow around the page, no wash, no frame, no badge, no sound, no full-screen effect. Empty space stays empty.
- **Intelligent.** The motion follows the structure. What becomes a heading gets more attention than what stays a paragraph.
- **A little magical, never showing off.** The interest is in the material: how a wave bends a letter, how ink finds an edge. Not in size, brightness or number of things.
- **Good on the fiftieth run.** Rich up close, quiet from a distance. Someone who looks elsewhere is not pulled back. Someone who looks closely finds a new detail.

| Avoid | Why | Instead |
| --- | --- | --- |
| Words flying sideways or across each other | The reader loses the place | Every word changes where it is |
| Confetti, sparkles, splashes, long trails | Funny once, annoying the third time | A few specks at the edge of the letters |
| Bounce and overshoot on text | Text feels loose | Fast start, soft landing |
| The whole page dims or blurs | Reads as loading | Untouched text stays still, pixel for pixel |
| Exactly the same splatter every time | It looks like a recorded video | Small seeded [variation](#variation) |
| A long ending | It feels slow even when it is short | The last 25% is almost invisible |

## Checks for every style

Test each one on both platforms, unless it says otherwise.

| # | Check | Limit |
| ---: | --- | --- |
| 1 | Total time | `ink` at most 650 ms. No style above 1,000 ms |
| 2 | First visible reaction after the press | Within 100 ms, also when the new text comes later |
| 3 | The document is changed and editable | Before the first animated frame. A key pressed during the animation is never lost or delayed |
| 4 | Any input: key, touch or click in the text, composition start, outside edit, width change | The animation ends in the same frame, and the finished text is there |
| 5 | Scrolling | The effect moves with the text, or ends at once. It never floats |
| 6 | Reading: for each line, the time in which neither old nor new words can be read | At most 120 ms for `ink` and `siri-wave`. For `blueprint`, measure it, shorten it as far as the look allows, and at most 300 ms |
| 7 | Finished text is fully readable | At 75% of the total time at the latest |
| 8 | Sharp ending | The last effect frame and the live text differ by at most 2 of 255 per channel. No jump, no colour flash, no change of weight |
| 9 | Untouched text | Unchanged pixel for pixel when only a selection is formatted |
| 10 | Undo | Instant and complete, in one step. The Undo message appears after the animation, never over it |
| 11 | Reduced motion | Crossfade of at most 160 ms. No particles, no distortion |
| 12 | Failure: no GPU, lost context, very large text, slow first frame | The finished text appears. If the first frame is not on screen after 250 ms, skip the animation |
| 13 | Left over after the end, after cancel, and after 50 fast runs | No nodes, inline styles, timers, layers or textures |
| 14 | Text | English, Chinese, mixed, long lines that wrap, lists, checkboxes, quotes, links, images. Do not break up Chinese words or accents |
| 15 | Light and dark | Both look intended. Dark is not an inverted copy |

For checks 6 and 7, count a line as readable when at least half of its final ink is there **(proposal)**. Confirm the number on the films: a person decides whether words can be read.

For check 8, compare the last frame in which the effect is still visible. A frame after the live text took over compares the text with itself and always passes. Links, muted text and checked items have their own final colours: the effect must reach each of them, not only the text colour.

For check 6, compare each line at the height it has in that frame. Do not align or scale words sideways first: that hides double images and drift.

### The repeat test

A single viewing proves nothing. Build a page or script that plays:

1. the same note 20 times, two seconds apart;
2. ten different notes, one after the other, with one second of reading between them;
3. each style beside the others.

Watch all of it at real speed. Then answer in writing for each style:

- On which run did it start to feel slow? What was the reason?
- Which single part did you notice every time? Make that part smaller.
- Could you read the headings while it ran?
- Did you still see something interesting on the last run?
- With the eyes on another part of the screen, did it pull them away?

A style passes when the answers for run 20 are as good as those for run 3. If it fails, first shorten it, then remove a part, and only then change its look. Report what you changed.

**(proposal)** When someone formats several times within a minute, later runs may be shorter: down to 75% of the time, with half the particles. It must not be noticeable as a change.

## The `ink` style

The words were pencilled in quickly. Now a good brush writes them properly. Fresh ink runs through the letters, finds its edges, and is dry.

One ink colour: the text colour of the theme. No grey wash, no rainbow, no gradient. In dark mode it is light ink on dark paper.

### Anatomy

Five parts, overlapping, together 620 ms **(proposal)**.

| Part | Time | What happens |
| --- | --- | --- |
| 0. Gather | While pressed | The letters that will change get very slightly heavier near the pressed control, as if ink were collecting: at most 0.4 px. No movement. It goes away when the press is cancelled |
| 1. Lift | 0 to 30% | The old letters dry out: they break up along a fine paper grain, like a brush running dry. They do not simply fade |
| 2. Front | 8 to 62% | One curved wet edge runs over the text from the pressed control. Its line is uneven, like liquid on paper, never a straight wipe |
| 3. Form | Behind the front, about 180 ms for each line | New letters begin as a thin inner stroke and swell to their real shape. For a moment the edge is soft and reaches out up to 1.5 px along the grain, then it pulls in and is sharp |
| 4. Dry | 60 to 100% | Edges, where ink collects, are darkest for a moment and become even. The live text takes over |

Movement curve: a fast start and a long, soft landing. The front is quickest in its first third.

These windows cannot all hold at once. Start from the [working windows](#working-windows-for-ink).

### Material

- Make the letters from a distance field, or an equally good method, so that thin, swollen and exact are one continuous shape. A blur with a threshold can work at small sizes. An opacity fade alone is not enough.
- The grain belongs to the page: it stays fixed to the text when scrolling and has the same scale on every screen density. It is only visible while the ink is wet.
- The wet edge may bend letters a little, at most 2 px, falling to nothing within one line height.
- Letters stay letters. At no time may a word look dirty, or a letter look like another one.

### Particles

A few specks at the wet edge, as when a full brush touches paper.

- At most 24 visible at once, at most 3 for each new heading, none for unchanged paragraphs.
- Radius 0.5 to 1.8 px. Same colour as the text.
- They start at the edge of a letter, move at most 12 px, live 120 to 220 ms, and are either pulled back into the letter or dry up. They do not fall, spin or leave a trail.
- If the animation is as good without them, take them out. If you only notice them when they are gone, the number is right.

### Hierarchy

- **New headings:** full effect, a little more ink, the only place with particles beyond one or two.
- **New list markers:** one small drop that becomes the bullet, number or box.
- **Text that stays the same:** only the passing of the front, at about one third of the strength.

### What it takes from the others

- From `siri-wave`: one wavefront from the pressed control, the gentle bend of the letters, the change in place, the strength that follows the press.
- From `blueprint`: the moment of construction. **(proposal)** A hairline stroke runs under a new heading just ahead of the letters, 1 px, drawn in one movement, and is soaked up by them. It is a brush line, not a dotted one.
- Not taken: rainbow colours, dotted lines, labels, corner marks.

### Variation

The choreography is always the same. The accidents are not. Use a seed for the shape of the wet edge, the grain offset and the specks: a new seed for each run, a fixed one in tests. The limits above hold for every seed. Test at least 200.

### Three films before one style

Make three short films with the same note, clearly different in material, for example:

1. **Brush:** the front follows the writing direction inside each line.
2. **Bloom:** ink comes up through the paper from inside the letters.
3. **Tide:** one wet edge crosses all lines, close to `siri-wave` in structure.

Choose one with the [checks](#checks-for-every-style) and the [repeat test](#the-repeat-test), and say why. Mixing is allowed when the result is simpler, not when it is richer.

### What the films decided

The first direction, **Brush**, was chosen without knowing its name. It is the only one that explains itself: a thin word, then the same word written properly, in reading order. **Bloom** made whole lines go grey at once and smeared old and new letters together. **Tide** ran against the reading direction and felt like `siri-wave` without its colours.

Two more rounds changed the plan above. Where they differ, this list is right:

| Decision | Why |
| --- | --- |
| 520 ms, not 620 | The last 155 ms of the first version were identical pictures. The end was only later, not softer |
| No specks | A speck above an "n" stood still long enough to read as an accent. The style is as good without them |
| A word never moves or grows sideways. The old one lifts at its old place, the new one forms at its final place | In the first version the last words of a heading slid by 58 px |
| Lines glide vertically with one shared value for the whole text, for old and new letters, over 200 ms | Without it, each line below a heading breaks into two levels. With one shared value, lines keep their order and cannot cross |
| A line with the same words, the same size and the same start only glides, with a light wet pass | It did not change, so it must not dissolve |
| A row that exists only after the change waits until the glide is 90% done | The line below has to clear its place first |
| The drop is for bullets only | Beside "1." it reads as a colon, and in a checkbox as a selected button |
| The edge reaches out at most 1 px in headings and 0.5 px in other text | More looks like dirt around the letters |
| The hairline is level and at most about one word ahead | A long, slanted line looks like a spelling mark |

The numbers are in `src/motion-spec.ts`. This page does not repeat them, so that there is one place to change.

## The existing styles

- `siri-wave` stays the default and keeps its look: distortion, colour split and calm settling.
- `blueprint` keeps its look: dotted lines that glide and resolve.
- `gemini` stays available on the web. It gets the checks, but no native version in this work.
- Measure all of them. Change only what fails, in its own commit, with films before and after.

Names are public API. Add `"ink"` to `FORMAT_TRANSITION_STYLES`, and keep all existing names, aliases and the default. An unknown name still falls back to the default. Load the ink engine only when it is used, like the others. The compatibility and package size tests must pass. When a list of names has to grow, add to it and remove nothing.

## Native iOS

### Where it belongs

| Target | Content |
| --- | --- |
| `NotesCore` | Pure timing, geometry, styles and the seeded variation. No UIKit, tested with `swift test`, also on Linux |
| `NotesUI` | A `Transitions` folder with the text capture, the Metal shaders and the layer. It works with `NoteTextEditor`, and an app with its own TextKit 2 text view can use it too |

The public API follows the web: a style value `siriWave`, `blueprint` or `ink`, with `siriWave` as default, set on the editor or through the environment. The present heading sweep becomes the fallback for devices where Metal is not available.

### How it works

- Draw both versions of the text once into textures, then animate only in the shader. No layout, no text drawing and no view updates for each frame.
- Capture the lines that are visible, plus a margin of 160 pt. Text outside changes without animation.
- Start at the control that was pressed. In a menu or from the keyboard, start at the top centre of the changed text.
- Follow the press: rise with about 140 ms, go away on cancel. Learn a person's usual press instead of using a fixed value.
- After formatting, keep the scroll position, the selection and the keyboard as they are.
- Run at the full rate of the display, 120 Hz where available, and ask for it with a preferred frame rate range.

### Traps on iOS

- Set the colour space of the Metal layer to sRGB. Without it, wide-colour screens show other colours and the ending flashes.
- Upload the captured pixels from a plain shared buffer with a blit copy into a private texture. A texture that directly uses the memory of a shared buffer stops the app in the iOS Simulator.
- Waiting for the next drawable can block. Do not do it on the main thread.
- Large screens at 3x can exceed the texture limit. Lower the scale of the capture; do not drop the effect.
- Restoring a selection can scroll the page and end the animation in its first frame.
- Reading the bounds of whole text rows gives the wrong shape of the wave. Use the bounds of the words.
- Folding, rotating, a second window, an incoming call, the app going to the background: the text must be finished at once.

### Performance

Measure in an optimised build. Report the device, the system and the number of runs.

| What | Limit |
| --- | --- |
| Capture of a full screen of text | 12 ms on the main thread |
| Main thread for each frame | 1 ms |
| GPU for each frame | 4 ms |
| Missed frames in one run | At most 1 at 120 Hz, none at 60 Hz |
| Memory above the normal state | 60 MB during the run, 0 afterwards |
| A note with 5,000 blocks | The same as a short note |

On the web: p95 of the frame time at most 20 ms on a normal laptop, also with the processor slowed four times, and no long task above 50 ms from the animation.

A simulator shows whether it looks right. Only a real device shows whether it is smooth. Without a device, say so.

## One source, two platforms

- All durations, windows, curves, distances and colours are in one TypeScript module. A script writes the Swift and Metal constants from it. A `--check` run fails when they differ, and runs in CI.
- Keep the shader calculation the same on both sides: same coordinates, same noise function, same seed, same result.
- **Test vectors:** the same list of times, positions and seeds gives the same numbers in TypeScript and Swift, within 0.001.
- **Picture test:** feed the same two text pictures into both shaders at 12 fixed times, light and dark, at 2x and 3x. The largest difference is 2 of 255. This compares the effects without comparing the font drawing of two systems.
- **Films:** web and iOS side by side, same note, same width, aligned on the first visible change, at real speed and at quarter speed.

## Known conflicts

Found by reading the code and calculating from its timing curves, before any film. Replace a calculated value with a measured one when you have it.

### Working windows for `ink`

This was the start for the films. The [later decisions](#what-the-films-decided) replace it.

At 620 ms the last line of the [anatomy](#anatomy) is fully formed at 90% of the run, and [check 7](#checks-for-every-style) allows 75%. Its old words are gone after the lift, and the new ones come about 380 ms later; check 6 allows 120 ms. The checks are limits and the windows are proposals, so the windows give way **(proposal)**:

| Part | Window |
| --- | --- |
| Lift | Follows the front in each line: from 10% before its arrival to 6% after it. Not one lift for the whole page |
| Front | 8 to 46% |
| Form | From the arrival, 29% (180 ms). The last line is formed at 75% |
| Dry | 60 to 100%. After 75% only the evenness of the ink changes, never the shape |

With smooth curves this leaves about 100 ms in which a line cannot be read. Give the form a fast start to get more room. When later runs are shorter, scale all windows together.

### Requirements against each other

| Conflict | Rule |
| --- | --- |
| Edges are darkest while they dry, but the only ink is the text colour, and nothing is darker than that | The inside of a letter is slightly lighter while wet and rises to the text colour. The edge never goes past it |
| Swollen edges, and an ending without a change of weight | The shape is exact before the live text returns. Blend the field into the real coverage of the text: a threshold alone rounds thin strokes |
| Text that stays the same gets a third of the front, but untouched text keeps every pixel | Unchanged blocks inside the formatted range feel the front. Everything outside the range is excluded from the effect, also a line next to it that the bend would reach |
| The document changes before the first animated frame, but the gather comes before the change | Check 3 counts from the lift. The gather draws over text that is still live and editable |
| A visible reaction within 100 ms, but the engine loads only when used | Load on hover, focus or press. The control shows its busy state without the engine. A shortcut has no press, so the busy state is its only early reaction |
| Every word changes where it is, but `blueprint` glides | Lines may glide vertically in `blueprint`, because that is its look. Words never do in `ink` |

### Requirements against the code

| Check | Today | Consequence |
| --- | --- | --- |
| 2 | Only `siri-wave` reacts to a press, and only when its engine is loaded | `ink` needs its own gather. `blueprint` and `gemini` rely on the control |
| 4 | The editor settles a run on `pointerdown` and `keydown`. The engines watch the width only through the window's `resize` event | Composition start, a received edit and a resized pane need their own path to `settle()`. Put it in the editor once, not in each engine |
| 5 | The layer scrolls with the page, but only the view plus 160 px is drawn | End the run when the scroll leaves the drawn area |
| 6 | `blueprint` hides the old text by about 6% and shows the new text from 60%: a gap of about 490 ms in the first line and 610 ms in the last. `siri-wave` has at most about 60 ms | `blueprint` fails and must change. `siri-wave` passes |
| 7 | `blueprint` reaches the last line at about 74%, `siri-wave` at 66 to 74% | Both pass with little room. With a stricter measure, 70% of the ink, both can miss the limit by 1% |
| 8 | `siri-wave` fades its layer over live text that is already visible, so soft edges are briefly heavier | Measure frames before the last one too |
| 12 | No engine has a limit for a slow first frame. A hidden page gets no animation frames at all | One timer of 250 ms, outside the frame loop, that ends in the finished text |
| 13 | `siri-wave` keeps one idle WebGL context, its program and a 30 s timer. It deletes the textures | Decide and write it down: release at the end, or name the pooled context as the one exception and prove that it does not grow |
| Limits | On the web a note of 2,000 or more top-level blocks is windowed and commits without a transition | Correct by check 12. The row for 5,000 blocks is a limit for iOS |

### Budgets and lists of names

- `./core` measures 97,565 of 98,274 bytes: 709 bytes are left. It exports `siri-wave-transition.ts` and `content-transform.ts` in full, so each fix there costs from this rest. Do not export `ink` from `./core`. Write the shared constants as separate exports, not as one object, so that a bundle drops what it does not use.
- The size limits stay. They have no row for `ink`: add one with the measured size.
- `FORMAT_TRANSITION_DURATIONS` needs `reverse` for each style, and this page gives none for `ink`. Start with 440 ms **(proposal)**.
- `normalizeFormatTransitionStyle` compares fixed names, and `transition-loader.ts` has a switch. Without a change in both, `"ink"` silently plays the default.
- Three styles are also written in `test/format-transition.test.mjs`, `scripts/entity.json`, `scripts/aeo-gen.mjs` and the style menu of the demo. A new entry or test file changes the counts that `test/docs.test.mjs` compares.

### iOS and parity

- `Package.swift` has no resources. Metal files are compiled by Xcode, not by `swift build` on Linux. Keep everything that needs `Bundle.module` or Metal behind `canImport`, and prove both builds. Write the generated constants into the shader file itself, so that no header has to be found.
- No CI job runs `swift test` on Linux. The macOS job builds and tests in a simulator. The test vectors need a place in one of them.
- **Memory.** A screen of 440 × 956 pt at 3x with the margin is 1,320 × 3,828 pixels: 20 MB in four channels. Two versions and their upload buffers are 81 MB, above the limit of 60. Store coverage in one channel where the text has one colour, and free each upload buffer after its copy.
- **Distance fields.** Calculating one for five million pixels on the processor does not fit in 12 ms, nor in the web's 50 ms. Do it on the GPU, or at a lower scale.
- **Noise.** A hash with `sin()` gives different values on different GPUs. Use integer arithmetic or one shared noise table, high precision on the web and `float` in Metal. Avoid screen derivatives.
- **120 Hz.** On a phone, the app must also set `CADisableMinimumFrameDurationOnPhone` in its `Info.plist`. A package cannot do it. Say so in `ios/README.md`.
- **Hiding the live text.** The heading sweep draws over live text and never hides it. A change in place has to hide it without touching the text storage. Decide this first: it also decides what happens to the caret and the selection.

## What to deliver

1. This page, kept up to date with what you learned.
2. `ink` on the web; `siri-wave`, `blueprint` and `ink` on iOS.
3. The tools: a recorder with a fixed clock, side by side films, the repeat test, the picture comparison and the measurements.
4. A page in the demo with all styles: same note, real speed, quarter speed, 20 times in a row, light, dark, reduced motion.
5. Documentation: the option in [API.md](API.md#noteeditor) and in [ios/README.md](../ios/README.md), and a short guide for adding another style.
6. One table: each style and platform against each check and each performance limit, with the measured value, the device, or "not measured". Never leave out a failure.

### Definition of done

- [ ] All existing tests pass, and no limit was raised.
- [ ] Each check has a test, or a written reason why it needs a person.
- [ ] Someone who sees `ink` for the first time says what happened to the text, not what the effect was.
- [ ] After 20 runs, nobody asks how to turn it off.
