"use client"

/** Keep synchronous editor events, keyboard handling and draft capture independent of the UI chunk. */
import { isTableCellSelection, type BlockNoteEditor } from "@blocknote/core"
import {
  DEFAULT_LINK_PROTOCOL, FormattingToolbarExtension, ShowSelectionExtension, VALID_LINK_PROTOCOLS,
} from "@blocknote/core/extensions"
import {
  LinkToolbarController, PositionPopover, useBlockNoteEditor, useEditorDOMElement, useEditorState,
  useExtension, type FloatingUIOptions,
} from "@blocknote/react"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { TextSelection, type EditorState, type SelectionBookmark } from "@tiptap/pm/state"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { getEditorSurfaceStore, useEditorSurfaceState } from "./editor-surface-state.ts"
import { isApplePlatform, isComposingKey } from "./editor-ui.ts"
import { noteToolbarMiddleware, useFloatingTransition } from "./floating-position.ts"
import { lazyComponent } from "./lazy-component.tsx"

const LinkFormFields = /* @__PURE__ */ lazyComponent(() => import("./link-toolbar.tsx").then(m => m.LinkFormFields))
const NoteLinkToolbar = /* @__PURE__ */ lazyComponent(() => import("./link-toolbar.tsx").then(m => m.NoteLinkToolbar))
const ReadOnlyLinkToolbarHost = /* @__PURE__ */ lazyComponent(() => import("./link-toolbar.tsx").then(m => m.ReadOnlyLinkToolbarHost))

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------

const WORD_CHAR_RE = /[\p{L}\p{N}_-]/u

/** Finds the word surrounding `offset` inside a text string (`""` if cursor is in whitespace/empty). */
export function findWordUnderCaret(text: string, offset: number): { start: number; end: number; word: string } {
  const clamped = Math.max(0, Math.min(offset, text.length))
  const atCursor = clamped < text.length && WORD_CHAR_RE.test(text[clamped]!)
  const beforeCursor = clamped > 0 && WORD_CHAR_RE.test(text[clamped - 1]!)
  if (!atCursor && !beforeCursor) return { start: clamped, end: clamped, word: "" }
  let start = clamped
  let end = clamped
  while (start > 0 && WORD_CHAR_RE.test(text[start - 1]!)) start--
  while (end < text.length && WORD_CHAR_RE.test(text[end]!)) end++
  return { start, end, word: text.slice(start, end) }
}

/** Normalizes a pasted/typed link URL, returning "" for blank or unsafe javascript/vbscript/data inputs. */
export function normalizeLinkUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  if (/^(?:javascript|vbscript|data):/i.test(trimmed)) return ""
  if (trimmed.startsWith("/") || trimmed.startsWith("#") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
    return trimmed
  }
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed)
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase()
    if (VALID_LINK_PROTOCOLS.includes(scheme)) return trimmed
    return ""
  }
  return `${DEFAULT_LINK_PROTOCOL}://${trimmed}`
}

/**
 * Validates raw link input, distinguishing an empty value (intended to unlink an existing link)
 * from malformed or disallowed protocols so invalid submissions stay open with inline validation.
 */
export function validateLinkUrl(raw: string):
  | { kind: "empty" }
  | { kind: "invalid"; reason: string }
  | { kind: "valid"; url: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { kind: "empty" }
  if (/^(?:javascript|vbscript|data):/i.test(trimmed)) {
    return { kind: "invalid", reason: "Unsupported link protocol. Use https://, http://, mailto:, /path, or #anchor." }
  }
  if (/\s/.test(trimmed)) {
    return { kind: "invalid", reason: "Links cannot contain spaces." }
  }
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed)
  if (schemeMatch && !VALID_LINK_PROTOCOLS.includes(schemeMatch[1]!.toLowerCase())) {
    return { kind: "invalid", reason: "Unsupported link protocol." }
  }
  const normalized = normalizeLinkUrl(trimmed)
  if (!normalized) {
    return { kind: "invalid", reason: "Enter a valid link address." }
  }
  return { kind: "valid", url: normalized }
}

function getWordRangeInProseMirror(state: EditorState): { from: number; to: number; text: string } {
  const { $from } = state.selection
  const parent = $from.parent
  if (!parent.isTextblock) return { from: $from.pos, to: $from.pos, text: "" }
  const blockStart = $from.start()
  const caretOffset = $from.parentOffset

  // Group contiguous text nodes so inline marks (bold/italic) within one word stay together.
  let runStart = 0
  let runText = ""
  let found: { startPos: number; text: string } | null = null
  parent.forEach((child, offset) => {
    if (found) return
    if (child.isText) {
      if (!runText) runStart = offset
      runText += child.text ?? ""
      return
    }
    if (caretOffset >= runStart && caretOffset <= offset && runText) {
      found = { startPos: blockStart + runStart, text: runText }
    }
    runText = ""
    runStart = offset + child.nodeSize
  })
  if (!found && runText && caretOffset >= runStart && caretOffset <= parent.content.size) {
    found = { startPos: blockStart + runStart, text: runText }
  }
  if (!found) return { from: $from.pos, to: $from.pos, text: "" }
  const localOffset = caretOffset - (found.startPos - blockStart)
  const word = findWordUnderCaret(found.text, localOffset)
  if (!word.word) return { from: $from.pos, to: $from.pos, text: "" }
  return { from: found.startPos + word.start, to: found.startPos + word.end, text: word.word }
}

// ---------------------------------------------------------------------------------------------
// Link form & selection Mod-K bridge
// ---------------------------------------------------------------------------------------------

const OPEN_LINK_EVENT = "one:open-link-editor"

type OpenLinkEventDetail = {
  range: { from: number; to: number }
  url: string
  text: string
  restoreEl?: HTMLElement | null
}

/** Opens the anchored link popover for the current selection (used by Selection bar's link button and Edit link). */
export function requestSelectionLinkPopover(
  editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  detail?: OpenLinkEventDetail,
): void {
  editor.domElement?.dispatchEvent(new CustomEvent(OPEN_LINK_EVENT, { bubbles: false, detail }))
}

type LinkDraft = {
  snapshotDoc: ProseMirrorNode
  range: { from: number; to: number }
  restoreSelection: SelectionBookmark
  capturedText: string
  text: string
  url: string
  twoFields: boolean
  isExisting: boolean
}

export function linkSchemaEnabled(editor: BlockNoteEditor<any, any, any>): boolean { // eslint-disable-line @typescript-eslint/no-explicit-any
  return "link" in editor.schema.inlineContentSchema && editor.schema.inlineContentSchema.link === "link"
}

export function canLinkSelection(editor: BlockNoteEditor<any, any, any>) {
  return editor.isEditable && linkSchemaEnabled(editor) && !isTableCellSelection(editor.prosemirrorState.selection)
}

export function selectedLinkUrl({ doc, selection }: EditorState): string {
  if (selection.empty || isTableCellSelection(selection)) return ""
  let url: string | undefined
  doc.nodesBetween(selection.from, selection.to, node => {
    if (url === "") return false
    if (!node.isText) return
    const href = node.marks.find(mark => mark.type.name === "link")?.attrs.href
    url = href && (url === undefined || url === href) ? href : ""
  })
  return url ?? ""
}

// ProseMirror skips text that cannot accept a mark. Reject a partial link instead.
export function canApplyLink(doc: ProseMirrorNode, from: number, to: number): boolean {
  const link = doc.type.schema.marks.link
  if (!link) return false
  let allowed = true
  doc.nodesBetween(from, to, (node, _pos, parent) => {
    if (!allowed) return false
    if (node.isText && (!parent?.type.allowsMarkType(link)
      || node.marks.some(mark => mark.type !== link && mark.type.excludes(link)))) allowed = false
  })
  return allowed
}

function captureLinkDraft(editor: BlockNoteEditor<any, any, any>): LinkDraft | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!canLinkSelection(editor)) return null
  const state = editor.prosemirrorState
  const { selection } = state
  if (selection.$from.sameParent(selection.$to) && selection.$from.parent.type.spec.code) return null

  const blocks = editor.getSelection()?.blocks || [editor.getTextCursorPosition().block]
  if (!blocks.some(b => b.content !== undefined)) return null

  if (selection.empty) {
    const existing = editor.getLinkMarkAtPos(selection.from)
    if (existing) {
      return {
        snapshotDoc: state.doc,
        range: { from: existing.from, to: existing.to },
        restoreSelection: selection.getBookmark(),
        capturedText: existing.text,
        text: existing.text,
        url: existing.href,
        twoFields: true,
        isExisting: true,
      }
    }
    const word = getWordRangeInProseMirror(state)
    return {
      snapshotDoc: state.doc,
      range: { from: word.from, to: word.to },
      restoreSelection: selection.getBookmark(),
      capturedText: word.text,
      text: word.text,
      url: "",
      twoFields: true,
      isExisting: false,
    }
  }

  const existingUrl = selectedLinkUrl(state)
  const selectedText = editor.getSelectedText()
  return {
    snapshotDoc: state.doc,
    range: { from: selection.from, to: selection.to },
    restoreSelection: selection.getBookmark(),
    capturedText: selectedText,
    text: selectedText,
    url: existingUrl,
    twoFields: false,
    isExisting: state.doc.rangeHasMark(selection.from, selection.to, state.schema.marks.link),
  }
}

/** A custom surface keeps its own hover/caret toolbar and shares only the range editor. */
export function NoteLinkToolbarController({ selectionOnly = false }: { selectionOnly?: boolean } = {}) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const editorDOMElement = useEditorDOMElement()
  const formattingToolbar = useExtension(FormattingToolbarExtension)
  const { showSelection } = useExtension(ShowSelectionExtension)
  const surfaceStore = getEditorSurfaceStore(editor)
  const surfaceState = useEditorSurfaceState(editor)
  const isEditable = useEditorState({ editor, selector: ({ editor: ed }) => ed.isEditable })
  const toolbarTransition = useFloatingTransition("toolbar")
  const [draft, setDraft] = useState<LinkDraft | null>(null)
  const [draftError, setDraftError] = useState<string | null>(null)
  const ownerTokenRef = useRef<number | undefined>(undefined)

  const openDraft = useCallback((explicitDetail?: OpenLinkEventDetail) => {
    if (editor.prosemirrorView.composing) return
    setDraftError(null)
    if (explicitDetail) {
      if (!editor.isEditable || !linkSchemaEnabled(editor)) return
      const state = editor.prosemirrorState
      const { from, to } = explicitDetail.range
      if (from < 0 || to > state.doc.content.size || from > to) return
      const next: LinkDraft = {
        url: explicitDetail.url,
        text: explicitDetail.text,
        twoFields: true,
        isExisting: true,
        range: { from, to },
        snapshotDoc: state.doc,
        capturedText: state.doc.textBetween(from, to),
        restoreSelection: state.selection.getBookmark(),
      }
      formattingToolbar?.store.setState(false)
      ownerTokenRef.current = surfaceStore.acquireSurface("linkDraftOpen")
      setDraft(next)
      return
    }
    const next = captureLinkDraft(editor)
    if (!next) return
    formattingToolbar?.store.setState(false)
    ownerTokenRef.current = surfaceStore.acquireSurface("linkDraftOpen")
    setDraft(next)
  }, [editor, formattingToolbar, surfaceStore])

  useEffect(() => {
    if (draft) {
      showSelection(true, "oneLinkPopover")
      if (ownerTokenRef.current === undefined) {
        ownerTokenRef.current = surfaceStore.acquireSurface("linkDraftOpen")
      }
      return () => {
        showSelection(false, "oneLinkPopover")
        surfaceStore.releaseSurface("linkDraftOpen", ownerTokenRef.current)
        ownerTokenRef.current = undefined
      }
    }
    surfaceStore.releaseSurface("linkDraftOpen", ownerTokenRef.current)
    ownerTokenRef.current = undefined
    return undefined
  }, [draft, showSelection, surfaceStore])

  useEffect(() => {
    const liveOwner = surfaceStore.getState().activeOwner
    if (draft && liveOwner.kind !== null && liveOwner.kind !== "linkDraftOpen") {
      setDraft(null)
    }
  }, [draft, surfaceState.activeOwner.kind, surfaceStore])

  // Close editing immediately if note becomes read-only or document changes externally behind the popover.
  useEffect(() => {
    if (!isEditable) setDraft(null)
  }, [isEditable])

  useEffect(() => {
    if (!draft) return
    const stopChange = editor.onChange(() => {
      const currentState = editor.prosemirrorState
      if (!editor.isEditable || !currentState.doc.eq(draft.snapshotDoc)) {
        setDraft(null)
      }
    })
    return stopChange
  }, [draft, editor])

  // Mod-K (Cmd+K on Apple, Ctrl+K elsewhere) and selection-bar / Edit-link triggers.
  useEffect(() => {
    if (!editorDOMElement) return
    const apple = isApplePlatform()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.shiftKey || event.repeat || isComposingKey(event, editor.prosemirrorView)) return
      if (selectionOnly && !formattingToolbar.store.state) return
      const mod = apple ? (event.metaKey && !event.ctrlKey) : (event.ctrlKey || event.metaKey)
      if (!mod || event.key.toLowerCase() !== "k") return
      if (!canLinkSelection(editor)) return
      event.preventDefault()
      event.stopPropagation()
      openDraft()
    }
    const onOpenEvent = (event: Event) => {
      const custom = event as CustomEvent<OpenLinkEventDetail | undefined>
      openDraft(custom.detail)
    }
    const onPointerOver = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.("a[href]")) NoteLinkToolbar.preload()
    }
    if (!selectionOnly) editorDOMElement.addEventListener("pointerover", onPointerOver)
    editorDOMElement.addEventListener("keydown", onKeyDown, true)
    editorDOMElement.addEventListener(OPEN_LINK_EVENT, onOpenEvent)
    return () => {
      editorDOMElement.removeEventListener("pointerover", onPointerOver)
      editorDOMElement.removeEventListener("keydown", onKeyDown, true)
      editorDOMElement.removeEventListener(OPEN_LINK_EVENT, onOpenEvent)
    }
  }, [editor, editorDOMElement, formattingToolbar, openDraft, selectionOnly])

  const restoreCaret = useCallback((target: LinkDraft) => {
    setDraft(null)
    setDraftError(null)
    try {
      const state = editor.prosemirrorState
      if (editor.prosemirrorView.composing || !state.doc.eq(target.snapshotDoc)) return
      editor.transact(tr => tr.setSelection(target.restoreSelection.resolve(tr.doc)))
      requestAnimationFrame(() => editor.focus())
    } catch {
      // Ignore if editor unmounted.
    }
  }, [editor])

  const applyDraft = useCallback((target: LinkDraft, rawUrl: string, rawText: string, unlink = false) => {
    if (editor.prosemirrorView.composing) return
    // A blank mixed selection is not an instruction to remove links.
    const validation = !target.twoFields && !unlink && rawUrl.trim() === target.url
      ? { kind: "unchanged" } as const
      : validateLinkUrl(rawUrl)
    if (validation.kind === "invalid") {
      setDraftError(validation.reason)
      return
    }
    if (validation.kind === "valid" && !target.twoFields && !canApplyLink(target.snapshotDoc, target.range.from, target.range.to)) {
      setDraftError("Some selected text cannot contain links. Select a smaller range.")
      return
    }
    setDraftError(null)
    setDraft(null)
    // Revalidate editability, schema capability, snapshot doc identity, range bounds, and non-code context.
    if (!editor.isEditable || !linkSchemaEnabled(editor)) return
    const state = editor.prosemirrorState
    if (!state.doc.eq(target.snapshotDoc)) return
    const max = state.doc.content.size
    if (target.range.from < 0 || target.range.to > max || target.range.from > target.range.to) return
    if (target.twoFields && state.doc.resolve(target.range.from).parent.type.spec.code) return
    const liveSliceText = state.doc.textBetween(target.range.from, target.range.to)
    if (liveSliceText !== target.capturedText) return

    if (validation.kind !== "valid") {
      if (validation.kind === "empty" && target.isExisting) {
        editor.transact(tr => {
          const linkMarkType = editor.pmSchema.marks.link
          if (linkMarkType) tr.removeMark(target.range.from, target.range.to, linkMarkType).setMeta("preventAutolink", true)
        })
      }
      requestAnimationFrame(() => editor.focus())
      return
    }
    const normalized = validation.url
    const linkMark = editor.pmSchema.mark("link", { href: normalized })
    const displayText = rawText.trim() ? rawText : normalized
    editor.transact(tr => {
      if (target.twoFields) {
        const existingText = tr.doc.textBetween(target.range.from, target.range.to)
        if (displayText !== existingText) {
          tr.insertText(displayText, target.range.from, target.range.to)
        }
        const linkEnd = target.range.from + displayText.length
        tr.addMark(target.range.from, linkEnd, linkMark)
        tr.setSelection(TextSelection.create(tr.doc, linkEnd))
      } else {
        tr.addMark(target.range.from, target.range.to, linkMark)
        tr.setSelection(target.restoreSelection.resolve(tr.doc))
      }
    })
    requestAnimationFrame(() => editor.focus())
  }, [editor])

  const linkToolbarFloating = useMemo<FloatingUIOptions>(() => ({
    useFloatingOptions: {
      ...(draft ? { open: false } : {}),
      placement: "bottom-start",
      middleware: noteToolbarMiddleware(editor),
    },
    useTransitionStylesProps: toolbarTransition,
  }), [draft, editor, toolbarTransition])

  const draftFloating = useMemo<FloatingUIOptions>(() => ({
    useFloatingOptions: {
      open: Boolean(draft),
      onOpenChange: (open, _event, reason) => {
        if (open) return
        if (reason === "escape-key" && draft) restoreCaret(draft)
        else {
          setDraft(null)
          setDraftError(null)
        }
      },
      placement: "bottom-start",
      middleware: noteToolbarMiddleware(editor, 8, 8, { selection: true }),
    },
    useTransitionStylesProps: toolbarTransition,
    focusManagerProps: { disabled: true },
    elementProps: { className: "one-z-tooltip-layer" },
  }), [draft, editor, restoreCaret, toolbarTransition])

  return (
    <>
      {!selectionOnly && (isEditable
        ? <LinkToolbarController linkToolbar={NoteLinkToolbar} floatingUIOptions={linkToolbarFloating} />
        : <ReadOnlyLinkToolbarHost editor={editor} />)}
      <PositionPopover position={draft?.range} {...draftFloating}>
        {draft && isEditable && (
          <div className="bn-form-popover one-link-popover">
            <LinkFormFields
              initialUrl={draft.url}
              initialText={draft.text}
              showTextField={draft.twoFields}
              isExisting={draft.isExisting}
              error={draftError}
              onClearError={() => setDraftError(null)}
              onSubmit={(u, t) => applyDraft(draft, u, t)}
              onUnlink={draft.isExisting && !draft.url ? () => applyDraft(draft, "", draft.text, true) : undefined}
              onCancel={() => restoreCaret(draft)}
            />
          </div>
        )}
      </PositionPopover>
    </>
  )
}
