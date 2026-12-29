import { type ReactNode } from "react";
export type NoteCardProps = {
    noteId?: string;
    title?: string;
    excerpt?: string;
    date?: string;
    thumbnail?: ReactNode;
    untitled?: string;
    empty?: string;
    onOpen?: () => void;
};
/** A paper preview. Only cards with an id inside NoteLibrary participate in moves. */
export declare function NoteCard({ noteId, title, excerpt, date, thumbnail, onOpen, untitled, empty }: NoteCardProps): import("react").JSX.Element;
