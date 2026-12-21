export declare const ColorSwatchGrid: {
    (props: {
        scope: import("./color-menu.tsx").ColorScope;
        autoFocus?: boolean;
        onLayout?: () => void;
        onDone?: (options?: {
            restoreTrigger?: boolean;
        }) => void;
    }): import("react").JSX.Element;
    preload(): void;
};
