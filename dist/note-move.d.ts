import { type ReactNode } from "react";
import { type FolderMotion } from "./folder-geometry.js";
/** Called at release, not on arrival. False or a rejection restores the source. */
export type MoveNote = (noteId: string, folderId: string) => void | boolean | Promise<void | boolean>;
export type NoteLibraryProps = {
    children: ReactNode;
    onMoveNote?: MoveNote;
    moveLabel?: string;
    cancelLabel?: string;
};
export type MovePhase = "open" | "receiving" | "receiving-held" | "held" | undefined;
export type Destination = {
    id: string;
    name: string;
    node: HTMLElement;
    phase: (state: MovePhase) => void;
    motion?: FolderMotion;
    drop?: MoveNote;
};
type Card = {
    id: string;
    node: HTMLElement;
};
declare class Gestures {
    readonly choose: (card: Card | null) => void;
    readonly folders: Map<string, Destination>;
    readonly cards: Map<string, HTMLElement>;
    readonly moving: Map<HTMLElement, object>;
    drag?: Card;
    over?: Destination;
    active?: {
        folder: Destination;
        stop: () => void;
    };
    persist?: MoveNote;
    constructor(choose: (card: Card | null) => void);
    hover(folder?: Destination): void;
    endDrag(): void;
    move: (noteId: string, folderId: string) => boolean;
    release(noteId: string, folderId: string, point?: {
        x: number;
        y: number;
    }): boolean;
}
export declare const LibraryContext: import("react").Context<{
    gestures: Gestures;
    moveLabel: string;
} | null>;
/** Connect a host's own menu or keyboard shortcut to the same release and receipt as drag. */
export declare function useMoveNote(): ((noteId: string, folderId: string) => boolean) | undefined;
/** Scope moves to the mounted cards and folders without owning the host's data. */
export declare function NoteLibrary({ children, onMoveNote, moveLabel, cancelLabel }: NoteLibraryProps): import("react").JSX.Element;
export {};
