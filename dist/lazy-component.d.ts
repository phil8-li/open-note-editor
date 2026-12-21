import { type ComponentType } from "react";
/** Warm a chunk without mounting the component. A warm first render must not suspend and lose focus. */
export declare function lazyComponent<Props extends object>(load: () => Promise<ComponentType<Props>>): {
    (props: Props): import("react").JSX.Element;
    preload(): void;
};
