/**
 * Editor keyboard model: Tab/Shift+Tab always consumed, two-step Escape, Mod+/ block menu,
 * Mod+Enter toggles to-dos. SEAM owned by pkg:block-menu (one-design/SPEC.md §7).
 * Foundation stub: no shortcuts (BlockNote defaults apply).
 */
import { createExtension } from "@blocknote/core";
export const noteKeyboardExtension = createExtension({
    key: "one-keyboard",
    keyboardShortcuts: {},
});
