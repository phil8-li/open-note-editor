import { type ReactNode } from "react";
import { type FolderMotion } from "./folder-geometry.js";
import { type MoveNote } from "./note-move.js";
export type FolderState = "closed" | "open" | "receiving";
export type FolderProps = {
    name: string;
    count?: number;
    state?: FolderState;
    size?: 144 | 120 | 88;
    action?: ReactNode;
    folderId?: string;
    onOpen?: () => void;
    onDropNote?: MoveNote;
    motion?: FolderMotion;
};
/** A paper folder. Only the name and actions participate in accessibility. */
export declare function Folder({ name, count, state, size, action, folderId, onOpen, onDropNote, motion }: FolderProps): import("react").JSX.Element;
export declare function FolderRow({ children }: {
    children: ReactNode;
}): import("react").JSX.Element;
