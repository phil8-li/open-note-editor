import type { DictationProvider } from "./voice.ts";
export declare function browserDictation({ language, processing, }: {
    language?: string;
    processing: "on-device" | "browser-managed";
}): DictationProvider | undefined;
