/**
 * Insert (slash) menu. SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Adapts BlockNote's keyed slash items to `NOTE_BLOCK_TYPES` catalog order, merges rare items on
 * non-empty queries, appends "✦ Format note with AI" when AI is active, and renders 32px single-line
 * rows with active-row description, empty state and footer hint.
 */
import { type DefaultSuggestionItem } from "@blocknote/core/extensions";
import { type NoteBlockTypeId } from "./editor-ui.ts";
export declare const ONE_MORE_BLOCKS_KEY = "one_more_blocks";
export declare const CATALOG_TO_BN_KEY: Record<NoteBlockTypeId, DefaultSuggestionItem["key"]>;
export type SlashMenuItem = {
    key: string;
    title: string;
    subtext: string;
    group: string;
    hint?: string;
    iconKind: "catalog" | "extra" | "ai";
    catalogId?: NoteBlockTypeId;
    aliases: readonly string[];
    onItemClick: () => void;
};
/**
 * Pure item builder keyed on BlockNote `DefaultSuggestionItem["key"]`.
 * - Featured `NOTE_BLOCK_TYPES` come first in catalog order (using `aliases` + `markdown` triggers).
 * - Non-empty queries merge remaining schema items (H4–6, toggle headings, emoji, …) in "More".
 * - When `hasAi` is true, appends `"Format note with AI"` last (or when matching a query).
 */
export declare function buildSlashMenuItems({ defaultItems, query, hasAi, onFormatNote, isApple, includeAll, includeMore, }: {
    defaultItems: readonly DefaultSuggestionItem[];
    query: string;
    hasAi: boolean;
    onFormatNote?: () => void;
    isApple?: boolean;
    includeAll?: boolean;
    includeMore?: boolean;
}): SlashMenuItem[];
/** Mounted inside `NoteEditorSurface` (which is rendered with `slashMenu={false}`). */
export declare function NoteSlashMenuController(): import("react").JSX.Element;
