"use client";
import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { DEFAULT_LINK_PROTOCOL, FormattingToolbarExtension, ShowSelectionExtension, VALID_LINK_PROTOCOLS, } from "@blocknote/core/extensions";
import { LinkToolbarController, PositionPopover, useBlockNoteEditor, useComponentsContext, useEditorDOMElement, useEditorState, useExtension, } from "@blocknote/react";
import { CopyIcon, ExternalLink, Link2, Pencil } from "@phil8-li/open-icon-library/react";
import { TextSelection } from "@tiptap/pm/state";
import { cloneElement, createElement, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, } from "react";
import { createPortal } from "react-dom";
import { TextIcon } from "./editor-icons.js";
import { getEditorSurfaceStore, useEditorSurfaceState } from "./editor-surface-state.js";
import { isApplePlatform, NOTE_ICON_SIZE, NOTE_ICON_STROKE } from "./editor-ui.js";
import { clampMenuViewportPosition, getEditorSafeBoundaryRect, getViewportRect, noteSlashMiddleware, noteToolbarMiddleware, useFloatingTransition, } from "./floating-position.js";
export { noteSlashMiddleware, noteToolbarMiddleware };
// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------
const WORD_CHAR_RE = /[\p{L}\p{N}_-]/u;
/** Finds the word surrounding `offset` inside a text string (`""` if cursor is in whitespace/empty). */
export function findWordUnderCaret(text, offset) {
    const clamped = Math.max(0, Math.min(offset, text.length));
    const atCursor = clamped < text.length && WORD_CHAR_RE.test(text[clamped]);
    const beforeCursor = clamped > 0 && WORD_CHAR_RE.test(text[clamped - 1]);
    if (!atCursor && !beforeCursor)
        return { start: clamped, end: clamped, word: "" };
    let start = clamped;
    let end = clamped;
    while (start > 0 && WORD_CHAR_RE.test(text[start - 1]))
        start--;
    while (end < text.length && WORD_CHAR_RE.test(text[end]))
        end++;
    return { start, end, word: text.slice(start, end) };
}
/** Normalizes a pasted/typed link URL, returning "" for blank or unsafe javascript/vbscript/data inputs. */
export function normalizeLinkUrl(raw) {
    const trimmed = raw.trim();
    if (!trimmed)
        return "";
    if (/^(?:javascript|vbscript|data):/i.test(trimmed))
        return "";
    if (trimmed.startsWith("/") || trimmed.startsWith("#") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
        return trimmed;
    }
    const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
    if (schemeMatch) {
        const scheme = schemeMatch[1].toLowerCase();
        if (VALID_LINK_PROTOCOLS.includes(scheme))
            return trimmed;
        return "";
    }
    return `${DEFAULT_LINK_PROTOCOL}://${trimmed}`;
}
/**
 * Validates raw link input, distinguishing an empty value (intended to unlink an existing link)
 * from malformed or disallowed protocols so invalid submissions stay open with inline validation.
 */
export function validateLinkUrl(raw) {
    const trimmed = raw.trim();
    if (!trimmed)
        return { kind: "empty" };
    if (/^(?:javascript|vbscript|data):/i.test(trimmed)) {
        return { kind: "invalid", reason: "Unsupported link protocol. Use https://, http://, mailto:, /path, or #anchor." };
    }
    if (/\s/.test(trimmed)) {
        return { kind: "invalid", reason: "Links cannot contain spaces." };
    }
    const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
    if (schemeMatch && !VALID_LINK_PROTOCOLS.includes(schemeMatch[1].toLowerCase())) {
        return { kind: "invalid", reason: "Unsupported link protocol." };
    }
    const normalized = normalizeLinkUrl(trimmed);
    if (!normalized) {
        return { kind: "invalid", reason: "Enter a valid link address." };
    }
    return { kind: "valid", url: normalized };
}
function safeExternalUrl(inputUrl) {
    try {
        const base = typeof window !== "undefined" ? window.location.href : "https://localhost";
        const parsed = new URL(inputUrl, base);
        if (parsed.protocol !== "javascript:" && parsed.protocol !== "vbscript:")
            return parsed.href;
    }
    catch { /* fallback below */ }
    return "#";
}
function getWordRangeInProseMirror(state) {
    const { $from } = state.selection;
    const parent = $from.parent;
    if (!parent.isTextblock)
        return { from: $from.pos, to: $from.pos, text: "" };
    const blockStart = $from.start();
    const caretOffset = $from.parentOffset;
    // Group contiguous text nodes so inline marks (bold/italic) within one word stay together.
    let runStart = 0;
    let runText = "";
    let found = null;
    parent.forEach((child, offset) => {
        if (found)
            return;
        if (child.isText) {
            if (!runText)
                runStart = offset;
            runText += child.text ?? "";
            return;
        }
        if (caretOffset >= runStart && caretOffset <= offset && runText) {
            found = { startPos: blockStart + runStart, text: runText };
        }
        runText = "";
        runStart = offset + child.nodeSize;
    });
    if (!found && runText && caretOffset >= runStart && caretOffset <= parent.content.size) {
        found = { startPos: blockStart + runStart, text: runText };
    }
    if (!found)
        return { from: $from.pos, to: $from.pos, text: "" };
    const localOffset = caretOffset - (found.startPos - blockStart);
    const word = findWordUnderCaret(found.text, localOffset);
    if (!word.word)
        return { from: $from.pos, to: $from.pos, text: "" };
    return { from: found.startPos + word.start, to: found.startPos + word.end, text: word.word };
}
// ---------------------------------------------------------------------------------------------
// Shared floating boundary middleware re-exported from ./floating-position.ts
// ---------------------------------------------------------------------------------------------
function mergeDescribedBy(existing, added) {
    const parts = [existing, added].filter((v) => Boolean(v && v.trim()));
    if (!parts.length)
        return undefined;
    return Array.from(new Set(parts.join(" ").split(/\s+/u))).join(" ");
}
function handleToolbarRovingKeyDown(container, event) {
    if (!container)
        return;
    const key = event.key;
    if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End")
        return;
    const buttons = Array.from(container.querySelectorAll("button"))
        .filter(el => el.offsetParent !== null && !el.disabled);
    if (buttons.length < 2)
        return;
    const idx = event.target instanceof HTMLButtonElement ? buttons.indexOf(event.target) : -1;
    if (idx < 0)
        return;
    event.preventDefault();
    let nextIdx = idx;
    if (key === "ArrowRight")
        nextIdx = (idx + 1) % buttons.length;
    else if (key === "ArrowLeft")
        nextIdx = (idx - 1 + buttons.length) % buttons.length;
    else if (key === "Home")
        nextIdx = 0;
    else
        nextIdx = buttons.length - 1;
    buttons[nextIdx]?.focus();
}
async function copyUrlToClipboard(url) {
    try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(url);
            return true;
        }
    }
    catch {
        // Fallback below.
    }
    try {
        const area = document.createElement("textarea");
        area.value = url;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(area);
        return ok;
    }
    catch {
        return false;
    }
}
// ---------------------------------------------------------------------------------------------
// Shared 500ms-delay tooltip (binds aria-describedby directly onto the interactive control)
// ---------------------------------------------------------------------------------------------
export function MenuTooltip({ mainTooltip, secondaryTooltip, placement = "top", fullWidth = false, disabled = false, children, }) {
    const editor = useBlockNoteEditor(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const anchorRef = useRef(null);
    const timerRef = useRef(null);
    const [coords, setCoords] = useState(null);
    const tooltipId = useId();
    const clearTimer = useCallback(() => {
        if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    }, []);
    const closeNow = useCallback(() => {
        clearTimer();
        setCoords(null);
    }, [clearTimer]);
    const openFromAnchor = useCallback(() => {
        const el = anchorRef.current;
        if (!el || typeof window === "undefined")
            return;
        const rect = el.getBoundingClientRect();
        if (!rect.width && !rect.height)
            return;
        if (placement === "right") {
            const preferRight = rect.right + 180 < window.innerWidth;
            setCoords({
                left: preferRight ? rect.right + 8 : Math.max(8, rect.left - 8),
                top: Math.max(8, Math.min(window.innerHeight - 36, rect.top + rect.height / 2)),
                place: preferRight ? "right" : "left",
            });
            return;
        }
        const useBottom = placement === "bottom" || rect.top < 48;
        setCoords({
            left: Math.max(16, Math.min(window.innerWidth - 16, rect.left + rect.width / 2)),
            top: useBottom ? rect.bottom + 6 : rect.top - 6,
            place: useBottom ? "bottom" : "top",
        });
    }, [placement]);
    const scheduleOpen = useCallback(() => {
        if (disabled)
            return;
        clearTimer();
        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            openFromAnchor();
        }, 500);
    }, [clearTimer, disabled, openFromAnchor]);
    useEffect(() => {
        if (disabled)
            closeNow();
    }, [closeNow, disabled]);
    const onFocusCapture = useCallback((event) => {
        const target = event.target;
        if (target?.matches?.(":focus-visible"))
            scheduleOpen();
    }, [scheduleOpen]);
    useEffect(() => () => clearTimer(), [clearTimer]);
    const isDirectDomElement = isValidElement(children) && typeof children.type === "string";
    // For composite trigger wrappers (e.g., Menu.Trigger / Popover.Trigger), attach aria-describedby directly to the interactive button.
    useLayoutEffect(() => {
        if (isDirectDomElement)
            return;
        const root = anchorRef.current;
        if (!root)
            return;
        const interactive = root.querySelector("button, a, input, [role='menuitem'], [role='option']");
        if (!interactive)
            return;
        if (interactive.getAttribute("data-one-orig-described") === null) {
            interactive.setAttribute("data-one-orig-described", interactive.getAttribute("aria-describedby") ?? "");
        }
        const base = interactive.getAttribute("data-one-orig-described") || undefined;
        const merged = mergeDescribedBy(base, coords ? tooltipId : undefined);
        if (merged)
            interactive.setAttribute("aria-describedby", merged);
        else
            interactive.removeAttribute("aria-describedby");
    }, [coords, isDirectDomElement, tooltipId]);
    let portalTarget = null;
    try {
        portalTarget = editor?.portalElement ?? null;
    }
    catch {
        portalTarget = null;
    }
    if (!portalTarget && typeof document !== "undefined")
        portalTarget = document.body;
    const tooltipNode = coords && portalTarget
        ? createPortal(_jsxs("div", { id: tooltipId, role: "tooltip", className: "bn-tooltip one-tooltip", "data-placement": coords.place, style: { left: `${coords.left}px`, top: `${coords.top}px` }, children: [_jsx("span", { children: mainTooltip }), secondaryTooltip && _jsx("kbd", { className: "one-kbd one-tooltip-shortcut", children: secondaryTooltip })] }), portalTarget)
        : null;
    if (isDirectDomElement) {
        const childEl = children; // eslint-disable-line @typescript-eslint/no-explicit-any
        const childProps = childEl.props;
        const origRef = childEl.ref;
        const mergedRef = (el) => {
            anchorRef.current = el;
            if (typeof origRef === "function")
                origRef(el);
            else if (origRef && typeof origRef === "object")
                origRef.current = el;
        };
        return (_jsxs(_Fragment, { children: [cloneElement(childEl, {
                    ref: mergedRef,
                    "aria-describedby": mergeDescribedBy(childProps["aria-describedby"], coords ? tooltipId : undefined),
                    onPointerEnter: (e) => { childProps.onPointerEnter?.(e); scheduleOpen(); },
                    onPointerLeave: (e) => { childProps.onPointerLeave?.(e); closeNow(); },
                    onPointerDown: (e) => { childProps.onPointerDown?.(e); closeNow(); },
                    onFocus: (e) => { childProps.onFocus?.(e); onFocusCapture(e); },
                    onBlur: (e) => { childProps.onBlur?.(e); closeNow(); },
                }), tooltipNode] }));
    }
    return (_jsxs("span", { ref: el => { anchorRef.current = el; }, className: fullWidth ? "one-tooltip-wrap one-tooltip-wrap-block" : "one-tooltip-wrap", onPointerEnter: scheduleOpen, onPointerLeave: closeNow, onPointerDown: closeNow, onFocus: onFocusCapture, onBlur: closeNow, children: [children, tooltipNode] }));
}
// ---------------------------------------------------------------------------------------------
// Link form & selection Mod-K bridge
// ---------------------------------------------------------------------------------------------
const OPEN_LINK_EVENT = "one:open-link-editor";
/** Opens the anchored link popover for the current selection (used by Selection bar's link button and Edit link). */
export function requestSelectionLinkPopover(editor, // eslint-disable-line @typescript-eslint/no-explicit-any
detail) {
    editor.domElement?.dispatchEvent(new CustomEvent(OPEN_LINK_EVENT, { bubbles: false, detail }));
}
const UnlinkIcon = ({ size = NOTE_ICON_SIZE, strokeWidth = NOTE_ICON_STROKE }) => createElement("svg", {
    xmlns: "http://www.w3.org/2000/svg",
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    strokeWidth,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
}, createElement("path", { d: "m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71" }), createElement("path", { d: "m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71" }), createElement("line", { x1: "8", y1: "2", x2: "8", y2: "5" }), createElement("line", { x1: "2", y1: "8", x2: "5", y2: "8" }), createElement("line", { x1: "16", y1: "19", x2: "16", y2: "22" }), createElement("line", { x1: "19", y1: "16", x2: "22", y2: "16" }));
function LinkFormFields({ initialUrl, initialText, showTextField, isExisting, error, onClearError, onSubmit, onCancel, }) {
    const [url, setUrl] = useState(initialUrl);
    const [text, setText] = useState(initialText);
    const urlInputRef = useRef(null);
    const textInputRef = useRef(null);
    useEffect(() => {
        setUrl(initialUrl);
        setText(initialText);
    }, [initialUrl, initialText]);
    useEffect(() => {
        const focusTarget = showTextField && !initialText ? textInputRef.current : urlInputRef.current;
        requestAnimationFrame(() => focusTarget?.focus());
    }, [initialText, showTextField]);
    const handleKeyDown = (event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            onSubmit(url, text);
            return;
        }
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
        }
    };
    return (_jsxs("div", { className: "one-link-form", role: "group", "aria-label": isExisting ? "Edit link" : "Add link", children: [showTextField && (_jsxs("label", { className: "one-link-field", children: [_jsx("span", { className: "one-link-field-icon", "aria-hidden": "true", children: _jsx(TextIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }), _jsx("input", { ref: textInputRef, type: "text", name: "title", className: "one-link-input", "aria-label": "Text", placeholder: "Link text", value: text, onChange: (e) => setText(e.currentTarget.value), onKeyDown: handleKeyDown })] })), _jsxs("label", { className: "one-link-field", children: [_jsx("span", { className: "one-link-field-icon", "aria-hidden": "true", children: _jsx(Link2, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }), _jsx("input", { ref: urlInputRef, type: "text", name: "url", className: "one-link-input", "aria-label": "URL", "aria-invalid": Boolean(error) || undefined, placeholder: isExisting ? "Edit link" : "Paste or type a link", value: url, onChange: (e) => {
                            onClearError?.();
                            setUrl(e.currentTarget.value);
                        }, onKeyDown: handleKeyDown })] }), error && (_jsx("div", { className: "one-link-error", role: "alert", children: error }))] }));
}
// ---------------------------------------------------------------------------------------------
// Existing-link hover/caret toolbar (rendered inside LinkToolbarController)
// ---------------------------------------------------------------------------------------------
function NoteLinkToolbar(props) {
    const editor = useBlockNoteEditor(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const Components = useComponentsContext();
    const surfaceStore = getEditorSurfaceStore(editor);
    const surfaceState = useEditorSurfaceState(editor);
    const isEditable = useEditorState({ editor, selector: ({ editor: ed }) => ed.isEditable });
    const toolbarElRef = useRef(null);
    const editTriggerRef = useRef(null);
    const ownerTokenRef = useRef(undefined);
    useEffect(() => {
        ownerTokenRef.current = surfaceStore.acquireSurface("linkOpen");
        return () => {
            surfaceStore.releaseSurface("linkOpen", ownerTokenRef.current);
            ownerTokenRef.current = undefined;
        };
    }, [surfaceStore]);
    const lastFocusTick = useRef(surfaceState.toolbarFocusTick);
    useEffect(() => {
        if (surfaceState.toolbarFocusTick === lastFocusTick.current)
            return;
        lastFocusTick.current = surfaceState.toolbarFocusTick;
        const first = toolbarElRef.current?.querySelector("button.one-tb-btn");
        first?.focus();
    }, [surfaceState.toolbarFocusTick]);
    if (!Components)
        return null;
    const canModify = isEditable && linkSchemaEnabled(editor);
    const snappedRange = { from: props.range.from, to: props.range.to };
    const snappedDoc = editor.prosemirrorState.doc;
    const snappedText = (() => {
        try {
            return snappedDoc.textBetween(snappedRange.from, snappedRange.to);
        }
        catch {
            return props.text;
        }
    })();
    return (_jsx("div", { ref: toolbarElRef, className: "one-toolbar-roving", onKeyDown: event => handleToolbarRovingKeyDown(toolbarElRef.current, event), children: _jsxs(Components.LinkToolbar.Root, { className: "bn-toolbar bn-link-toolbar one-link-toolbar", children: [canModify && (_jsx(MenuTooltip, { mainTooltip: "Edit link", children: _jsxs("button", { ref: editTriggerRef, type: "button", className: "one-tb-btn one-link-edit-btn", "aria-label": "Edit link", onMouseDown: event => event.preventDefault(), onClick: () => {
                            props.setToolbarOpen?.(false);
                            requestSelectionLinkPopover(editor, {
                                range: snappedRange,
                                url: props.url,
                                text: props.text,
                                restoreEl: editTriggerRef.current,
                            });
                        }, children: [_jsx(Pencil, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }), _jsx("span", { children: "Edit link" })] }) })), _jsx(MenuTooltip, { mainTooltip: "Open in new tab", children: _jsx("button", { type: "button", className: "one-tb-btn", "aria-label": "Open in new tab", onClick: () => {
                            window.open(safeExternalUrl(props.url), "_blank", "noopener,noreferrer");
                        }, children: _jsx(ExternalLink, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }) }) }), _jsx(MenuTooltip, { mainTooltip: "Copy link", children: _jsx("button", { type: "button", className: "one-tb-btn", "aria-label": "Copy link", onClick: () => {
                            void copyUrlToClipboard(props.url);
                        }, children: _jsx(CopyIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }) }) }), canModify && (_jsx(MenuTooltip, { mainTooltip: "Remove link", children: _jsx("button", { type: "button", className: "one-tb-btn", "aria-label": "Remove link", onClick: () => {
                            if (!editor.isEditable || !linkSchemaEnabled(editor))
                                return;
                            const state = editor.prosemirrorState;
                            if (!state.doc.eq(snappedDoc))
                                return;
                            if (snappedRange.from < 0 || snappedRange.to > state.doc.content.size || snappedRange.from > snappedRange.to)
                                return;
                            if (state.doc.textBetween(snappedRange.from, snappedRange.to) !== snappedText)
                                return;
                            editor.transact(tr => {
                                const linkMarkType = editor.pmSchema.marks.link;
                                if (linkMarkType)
                                    tr.removeMark(snappedRange.from, snappedRange.to, linkMarkType).setMeta("preventAutolink", true);
                            });
                            props.setToolbarOpen?.(false);
                            editor.focus();
                        }, children: _jsx("span", { "aria-hidden": "true", children: _jsx(UnlinkIcon, {}) }) }) }))] }) }));
}
function linkSchemaEnabled(editor) {
    return "link" in editor.schema.inlineContentSchema && editor.schema.inlineContentSchema.link === "link";
}
function captureLinkDraft(editor) {
    if (!editor.isEditable || !linkSchemaEnabled(editor))
        return null;
    const state = editor.prosemirrorState;
    const { selection } = state;
    if (selection.$from.parent.type.spec.code)
        return null;
    const blocks = editor.getSelection()?.blocks || [editor.getTextCursorPosition().block];
    if (!blocks.some(b => b.content !== undefined))
        return null;
    if (selection.empty) {
        const existing = editor.getLinkMarkAtPos(selection.from);
        if (existing) {
            return {
                snapshotDoc: state.doc,
                range: { from: existing.from, to: existing.to },
                restoreSelection: { from: selection.from, to: selection.to },
                capturedText: existing.text,
                text: existing.text,
                url: existing.href,
                twoFields: true,
                isExisting: true,
            };
        }
        const word = getWordRangeInProseMirror(state);
        return {
            snapshotDoc: state.doc,
            range: { from: word.from, to: word.to },
            restoreSelection: { from: selection.from, to: selection.to },
            capturedText: word.text,
            text: word.text,
            url: "",
            twoFields: true,
            isExisting: false,
        };
    }
    const existingUrl = editor.getSelectedLinkUrl() ?? "";
    const selectedText = editor.getSelectedText();
    return {
        snapshotDoc: state.doc,
        range: { from: selection.from, to: selection.to },
        restoreSelection: { from: selection.from, to: selection.to },
        capturedText: selectedText,
        text: selectedText,
        url: existingUrl,
        twoFields: false,
        isExisting: Boolean(existingUrl),
    };
}
/** Read-only link toolbar allowing readers to open or copy links when the editor is non-editable. */
function ReadOnlyLinkToolbarHost({ editor }) {
    const surfaceStore = getEditorSurfaceStore(editor);
    const [hovered, setHovered] = useState(null);
    const barRef = useRef(null);
    const closeTimerRef = useRef(undefined);
    const ownerTokenRef = useRef(undefined);
    const clearClose = () => {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = undefined;
    };
    const scheduleClose = useCallback(() => {
        clearClose();
        closeTimerRef.current = setTimeout(() => setHovered(null), 220);
    }, []);
    useEffect(() => {
        const dom = editor.domElement;
        if (!dom)
            return;
        const openForLink = (anchor) => {
            const href = anchor.getAttribute("href");
            if (!href)
                return;
            clearClose();
            const rect = anchor.getBoundingClientRect();
            const safe = getEditorSafeBoundaryRect(editor, 8) ?? getViewportRect(8);
            const pos = clampMenuViewportPosition({
                anchorRect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
                menuWidth: 88,
                menuHeight: 40,
                safe,
                placement: "bottom-start",
                gap: 6,
            });
            setHovered({ url: href, anchorEl: anchor, pos: { left: pos.left, top: pos.top } });
        };
        const onMouseOver = (event) => {
            const a = event.target?.closest?.("a[href]");
            if (a && dom.contains(a))
                openForLink(a);
        };
        const onMouseOut = (event) => {
            const from = event.target?.closest?.("a[href]");
            const to = event.relatedTarget;
            if (from && (!to || (!from.contains(to) && !barRef.current?.contains(to))))
                scheduleClose();
        };
        const onFocusIn = (event) => {
            const a = event.target?.closest?.("a[href]");
            if (a && dom.contains(a))
                openForLink(a);
        };
        dom.addEventListener("mouseover", onMouseOver);
        dom.addEventListener("mouseout", onMouseOut);
        dom.addEventListener("focusin", onFocusIn);
        return () => {
            clearClose();
            dom.removeEventListener("mouseover", onMouseOver);
            dom.removeEventListener("mouseout", onMouseOut);
            dom.removeEventListener("focusin", onFocusIn);
        };
    }, [editor, scheduleClose]);
    useEffect(() => {
        if (hovered) {
            ownerTokenRef.current = surfaceStore.acquireSurface("linkOpen");
            return () => {
                surfaceStore.releaseSurface("linkOpen", ownerTokenRef.current);
                ownerTokenRef.current = undefined;
            };
        }
        surfaceStore.releaseSurface("linkOpen", ownerTokenRef.current);
        ownerTokenRef.current = undefined;
        return undefined;
    }, [hovered, surfaceStore]);
    const portalTarget = editor.portalElement ?? (typeof document !== "undefined" ? document.body : null);
    if (!hovered || !portalTarget)
        return null;
    return createPortal(_jsxs("div", { ref: barRef, className: "bn-toolbar bn-link-toolbar one-link-toolbar one-readonly-link-toolbar", style: { position: "fixed", left: hovered.pos.left, top: hovered.pos.top }, onMouseEnter: clearClose, onMouseLeave: scheduleClose, onKeyDown: event => {
            if (event.key === "Escape") {
                event.preventDefault();
                setHovered(null);
                hovered.anchorEl.focus();
                return;
            }
            handleToolbarRovingKeyDown(barRef.current, event);
        }, children: [_jsx(MenuTooltip, { mainTooltip: "Open in new tab", children: _jsx("button", { type: "button", className: "one-tb-btn", "aria-label": "Open in new tab", onClick: () => window.open(safeExternalUrl(hovered.url), "_blank", "noopener,noreferrer"), children: _jsx(ExternalLink, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }) }) }), _jsx(MenuTooltip, { mainTooltip: "Copy link", children: _jsx("button", { type: "button", className: "one-tb-btn", "aria-label": "Copy link", onClick: () => { void copyUrlToClipboard(hovered.url); }, children: _jsx(CopyIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }) }) })] }), portalTarget);
}
/** Mounted inside `NoteEditorSurface` (which is rendered with `linkToolbar={false}`). */
export function NoteLinkToolbarController() {
    const editor = useBlockNoteEditor(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const editorDOMElement = useEditorDOMElement();
    const formattingToolbar = useExtension(FormattingToolbarExtension);
    const { showSelection } = useExtension(ShowSelectionExtension);
    const surfaceStore = getEditorSurfaceStore(editor);
    const surfaceState = useEditorSurfaceState(editor);
    const isEditable = useEditorState({ editor, selector: ({ editor: ed }) => ed.isEditable });
    const toolbarTransition = useFloatingTransition("toolbar");
    const [draft, setDraft] = useState(null);
    const [draftError, setDraftError] = useState(null);
    const ownerTokenRef = useRef(undefined);
    const openDraft = useCallback((explicitDetail) => {
        setDraftError(null);
        if (explicitDetail) {
            if (!editor.isEditable || !linkSchemaEnabled(editor))
                return;
            const state = editor.prosemirrorState;
            const { from, to } = explicitDetail.range;
            if (from < 0 || to > state.doc.content.size || from > to)
                return;
            const next = {
                url: explicitDetail.url,
                text: explicitDetail.text,
                twoFields: true,
                isExisting: true,
                range: { from, to },
                snapshotDoc: state.doc,
                capturedText: state.doc.textBetween(from, to),
                restoreSelection: { from: state.selection.from, to: state.selection.to },
            };
            formattingToolbar?.store.setState(false);
            ownerTokenRef.current = surfaceStore.acquireSurface("linkDraftOpen");
            setDraft(next);
            return;
        }
        const next = captureLinkDraft(editor);
        if (!next)
            return;
        formattingToolbar?.store.setState(false);
        ownerTokenRef.current = surfaceStore.acquireSurface("linkDraftOpen");
        setDraft(next);
    }, [editor, formattingToolbar, surfaceStore]);
    useEffect(() => {
        const active = Boolean(draft);
        showSelection(active, "oneLinkPopover");
        if (active) {
            if (ownerTokenRef.current === undefined) {
                ownerTokenRef.current = surfaceStore.acquireSurface("linkDraftOpen");
            }
            return () => {
                showSelection(false, "oneLinkPopover");
                surfaceStore.releaseSurface("linkDraftOpen", ownerTokenRef.current);
                ownerTokenRef.current = undefined;
            };
        }
        surfaceStore.releaseSurface("linkDraftOpen", ownerTokenRef.current);
        ownerTokenRef.current = undefined;
        return undefined;
    }, [draft, showSelection, surfaceStore]);
    useEffect(() => {
        const liveOwner = surfaceStore.getState().activeOwner;
        if (draft && liveOwner.kind !== null && liveOwner.kind !== "linkDraftOpen") {
            setDraft(null);
        }
    }, [draft, surfaceState.activeOwner.kind, surfaceStore]);
    // Close editing immediately if note becomes read-only or document changes externally behind the popover.
    useEffect(() => {
        if (!isEditable)
            setDraft(null);
    }, [isEditable]);
    useEffect(() => {
        if (!draft)
            return;
        const stopChange = editor.onChange(() => {
            const currentState = editor.prosemirrorState;
            if (!editor.isEditable || !currentState.doc.eq(draft.snapshotDoc)) {
                setDraft(null);
            }
        });
        return stopChange;
    }, [draft, editor]);
    // Mod-K (Cmd+K on Apple, Ctrl+K elsewhere) and selection-bar / Edit-link triggers.
    useEffect(() => {
        if (!editorDOMElement)
            return;
        const apple = isApplePlatform();
        const onKeyDown = (event) => {
            if (event.altKey || event.shiftKey || event.repeat)
                return;
            const mod = apple ? (event.metaKey && !event.ctrlKey) : (event.ctrlKey || event.metaKey);
            if (!mod || event.key.toLowerCase() !== "k")
                return;
            if (!editor.isEditable || !linkSchemaEnabled(editor))
                return;
            event.preventDefault();
            event.stopPropagation();
            openDraft();
        };
        const onOpenEvent = (event) => {
            const custom = event;
            openDraft(custom.detail);
        };
        editorDOMElement.addEventListener("keydown", onKeyDown, true);
        editorDOMElement.addEventListener(OPEN_LINK_EVENT, onOpenEvent);
        return () => {
            editorDOMElement.removeEventListener("keydown", onKeyDown, true);
            editorDOMElement.removeEventListener(OPEN_LINK_EVENT, onOpenEvent);
        };
    }, [editor, editorDOMElement, openDraft]);
    const restoreCaret = useCallback((target) => {
        setDraft(null);
        setDraftError(null);
        try {
            const state = editor.prosemirrorState;
            if (!state.doc.eq(target.snapshotDoc))
                return;
            editor.transact(tr => {
                const max = tr.doc.content.size;
                const from = Math.max(0, Math.min(target.restoreSelection.from, max));
                const to = Math.max(from, Math.min(target.restoreSelection.to, max));
                tr.setSelection(TextSelection.create(tr.doc, from, to));
            });
            requestAnimationFrame(() => editor.focus());
        }
        catch {
            // Ignore if editor unmounted.
        }
    }, [editor]);
    const applyDraft = useCallback((target, rawUrl, rawText) => {
        const validation = validateLinkUrl(rawUrl);
        if (validation.kind === "invalid") {
            setDraftError(validation.reason);
            return;
        }
        setDraftError(null);
        setDraft(null);
        // Revalidate editability, schema capability, snapshot doc identity, range bounds, and non-code context.
        if (!editor.isEditable || !linkSchemaEnabled(editor))
            return;
        const state = editor.prosemirrorState;
        if (!state.doc.eq(target.snapshotDoc))
            return;
        const max = state.doc.content.size;
        if (target.range.from < 0 || target.range.to > max || target.range.from > target.range.to)
            return;
        const $from = state.doc.resolve(target.range.from);
        if ($from.parent.type.spec.code)
            return;
        const liveSliceText = state.doc.textBetween(target.range.from, target.range.to);
        if (liveSliceText !== target.capturedText)
            return;
        if (validation.kind === "empty") {
            if (target.isExisting) {
                editor.transact(tr => {
                    const linkMarkType = editor.pmSchema.marks.link;
                    if (linkMarkType)
                        tr.removeMark(target.range.from, target.range.to, linkMarkType).setMeta("preventAutolink", true);
                });
            }
            requestAnimationFrame(() => editor.focus());
            return;
        }
        const normalized = validation.url;
        const linkMark = editor.pmSchema.mark("link", { href: normalized });
        const displayText = rawText.trim() ? rawText : normalized;
        editor.transact(tr => {
            if (target.twoFields) {
                const existingText = tr.doc.textBetween(target.range.from, target.range.to);
                if (displayText !== existingText) {
                    tr.insertText(displayText, target.range.from, target.range.to);
                }
                const linkEnd = target.range.from + displayText.length;
                tr.addMark(target.range.from, linkEnd, linkMark);
                tr.setSelection(TextSelection.create(tr.doc, linkEnd));
            }
            else {
                tr.addMark(target.range.from, target.range.to, linkMark);
                tr.setSelection(TextSelection.create(tr.doc, target.range.from, target.range.to));
            }
        });
        requestAnimationFrame(() => editor.focus());
    }, [editor]);
    const linkToolbarFloating = useMemo(() => ({
        useFloatingOptions: {
            ...(draft ? { open: false } : {}),
            placement: "bottom-start",
            middleware: noteToolbarMiddleware(editor),
        },
        useTransitionStylesProps: toolbarTransition,
    }), [draft, editor, toolbarTransition]);
    const draftFloating = useMemo(() => ({
        useFloatingOptions: {
            open: Boolean(draft),
            onOpenChange: (open, _event, reason) => {
                if (open)
                    return;
                if (reason === "escape-key" && draft)
                    restoreCaret(draft);
                else {
                    setDraft(null);
                    setDraftError(null);
                }
            },
            placement: "bottom-start",
            middleware: noteToolbarMiddleware(editor),
        },
        useTransitionStylesProps: toolbarTransition,
        focusManagerProps: { disabled: true },
        elementProps: { className: "one-z-tooltip-layer" },
    }), [draft, editor, restoreCaret, toolbarTransition]);
    return (_jsxs(_Fragment, { children: [isEditable
                ? _jsx(LinkToolbarController, { linkToolbar: NoteLinkToolbar, floatingUIOptions: linkToolbarFloating })
                : _jsx(ReadOnlyLinkToolbarHost, { editor: editor }), _jsx(PositionPopover, { position: draft?.range, ...draftFloating, children: draft && isEditable && (_jsx("div", { className: "bn-form-popover one-link-popover", children: _jsx(LinkFormFields, { initialUrl: draft.url, initialText: draft.text, showTextField: draft.twoFields, isExisting: draft.isExisting, error: draftError, onClearError: () => setDraftError(null), onSubmit: (u, t) => applyDraft(draft, u, t), onCancel: () => restoreCaret(draft) }) })) })] }));
}
