import { type BlockMenuSurfaceState } from "./editor-surface-state.ts";
type BlockMenuFocusMode = "restore-bookmark" | "restore-target-block" | "restore-block-selected" | "keep-selection" | "restore-if-lost" | "none";
export type BlockActionsMenuProps = {
    blockMenu: BlockMenuSurfaceState;
    closing?: boolean;
    onDismiss: (options?: {
        focusMode?: BlockMenuFocusMode;
    }) => void;
};
/**
 * Portaled Block Actions Menu shared by grip clicks, keyboard `Mod+/`, step-1 Escape -> `Enter`,
 * and coarse-pointer action button. Mounts only while the menu is open or fading out.
 */
export declare function BlockActionsMenu({ blockMenu, closing, onDismiss }: BlockActionsMenuProps): import("react").JSX.Element | null;
export { NoteBlockMenuHost } from "./menu-controllers.tsx";
/** The announcement lives in the eager host, separate from this portaled menu. */
export declare function BlockMenuPopover(): import("react").ReactPortal | null;
