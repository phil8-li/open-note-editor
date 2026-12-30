"use client"

import { ArrowUp, Check, CopyIcon, Ellipsis, RotateCcw, Trash2, XIcon } from "@phil8-li/open-icon-library/react"
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import {
  commentParts, editCommentDraft, insertCommentMention,
  type NoteCommentDraft, type NoteCommentEntry, type NoteCommentOptions,
  type NoteCommentPerson, type NoteCommentRange, type NoteCommentThread,
} from "./comment-model.ts"
import { NOTE_ICON_SIZE, NOTE_ICON_STROKE } from "./editor-ui.ts"

const icon = { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }
const relative = new Intl.RelativeTimeFormat("en", { style: "narrow" })
const composingKey = ({ nativeEvent }: KeyboardEvent) => nativeEvent.isComposing || nativeEvent.keyCode === 229

export const noteCommentLabels = {
  comment: "Comment", reply: "Reply to {name}", deletedAccount: "Deleted account", send: "Send", close: "Close", more: "More actions",
  resolve: "Resolve", resolved: "Resolved", reopen: "Reopen", delete: "Delete", copyText: "Copy text", copied: "Copied",
  showMore: "Show more", mentions: "Mentions", assistantHint: "The assistant will answer here.",
  working: "Working…", sending: "Sending…", stop: "Stop", failed: "The reply failed.",
  stopped: "Stopped", idle: "Not started", askAgain: "Ask again", retry: "Try again", replace: "Replace", copy: "Copy", error: "That didn’t work.",
  changed: "The original text changed", detached: "Detached", draft: "Draft", discard: "Discard",
  relativeTime(date: Date) {
    const minutes = Math.floor((Date.now() - date.getTime()) / 60000)
    if (minutes < 1) return "Just now"
    if (minutes < 60) return relative.format(-minutes, "minute")
    if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), "hour")
    return relative.format(-Math.floor(minutes / 1440), "day")
  },
}
export type NoteCommentLabels = typeof noteCommentLabels
export type NoteCommentCardProps = NoteCommentOptions & {
  thread: NoteCommentThread
  status: "attached" | "changed" | "detached"
  active?: boolean
  /** The card is collecting the first comment on a selection. */
  composing?: boolean
  onActivate?: () => void
  onCreated?: (threadId: string) => void
  onClose?: () => void
  onDiscard?: () => void
  /** Read the mapped selection again just before creating the thread. */
  getRange?: () => NoteCommentRange | null
  labels?: Partial<NoteCommentLabels>
}

function Avatar({ person }: { person: Pick<NoteCommentPerson, "avatar" | "name"> }) {
  return <span className="one-comment-avatar" aria-hidden="true" data-corner-shape="round">
    {person.avatar ?? person.name.trim().match(/^./u)?.[0].toUpperCase()}
  </span>
}

function Author({ entry, labels }: { entry: NoteCommentEntry; labels: NoteCommentLabels }) {
  const date = new Date(entry.createdAt)
  const author = entry.author ?? { name: labels.deletedAccount }
  return <>
    <Avatar person={author} />
    <span className="one-comment-name" title={author.name}>{author.name}</span>
    {Number.isFinite(date.getTime()) && <time dateTime={entry.createdAt} title={date.toLocaleString()}>
      {labels.relativeTime(date)}
    </time>}
  </>
}

function canAskAgain(state: NoteCommentEntry["state"]) {
  return state === "failed" || state === "stopped" || state === "idle"
}

function body(entry: NoteCommentDraft) {
  return commentParts(entry).map((part, i) => part.id
    ? <span className="one-comment-mention" key={i}>{part.text}</span> : part.text)
}

function DraftPreview({ draft, labels }: { draft: NoteCommentDraft; labels: NoteCommentLabels }) {
  return <span className="one-comment-draft">
    <span className="one-comment-status">{labels.draft}</span>
    <span className="one-comment-body">{body(draft)}</span>
  </span>
}

function Preview({ thread, labels, reason, onActivate, draft }: {
  thread: NoteCommentThread; labels: NoteCommentLabels; reason?: string; onActivate?: () => void
  draft?: NoteCommentDraft
}) {
  const first = thread.comments[0]
  const text = useRef<HTMLSpanElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const el = text.current
    if (!el) return
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [first?.body])
  return <button type="button" className="one-comment-preview" onClick={onActivate}>
    {thread.resolved && <span className="one-comment-status">{labels.resolved}</span>}
    {reason && <span className="one-comment-status">{reason}
      {thread.range?.quote && <span className="one-comment-quote">{thread.range.quote}</span>}
    </span>}
    {first ? <>
      <span className="one-comment-head"><Author entry={first} labels={labels} /></span>
      <span ref={text} className="one-comment-body">{body(first)}
        {!first.body && (first.state ? labels[first.state] : first.suggestion?.text)}
      </span>
      {(clipped || thread.comments.length > 1 || first.suggestion) &&
        <span className="one-comment-more">{labels.showMore}</span>}
    </> : !draft && labels.comment}
    {draft && <DraftPreview draft={draft} labels={labels} />}
  </button>
}

function Menu({ labels, remove, copy, copying, removing }: {
  labels: NoteCommentLabels; remove?: () => void; copy?: () => void; copying: boolean; removing: boolean
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    const el = menu.current
    if (!open || !el) return
    // Entries scroll below the card that holds this menu. Follow the trigger as
    // shown, and open upward when a popover clips the space below it.
    const card = el.offsetParent as HTMLElement
    const button = trigger.current!.getBoundingClientRect()
    const above = button.top - card.getBoundingClientRect().top - card.clientTop + card.scrollTop
    const end = card.scrollTop + card.clientHeight
    const below = above + button.height + 4
    const fits = getComputedStyle(card).overflowY === "visible" || below + el.offsetHeight <= end
    el.style.top = (fits ? below : Math.max(card.scrollTop, above - el.offsetHeight - 4)) + "px"
    el.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true })
  }, [open])
  if (!copy && !remove) return null
  return <div className="one-comment-actions" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }} onKeyDown={event => {
    if (!open || composingKey(event)) return
    if (event.key === "Escape") {
      event.stopPropagation()
      event.preventDefault()
      close()
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const buttons = Array.from(menu.current!.querySelectorAll<HTMLButtonElement>("button:enabled"))
      if (!buttons.length) return
      const index = buttons.indexOf(event.target as HTMLButtonElement)
      buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus()
    }
  }}>
    <button type="button" title={labels.more} aria-label={labels.more} ref={trigger} aria-haspopup="menu"
      aria-expanded={open} onClick={() => setOpen(!open)}><Ellipsis {...icon} /></button>
    {open && <div role="menu" aria-label={labels.more} ref={menu} className="one-comment-menu"
      onMouseDown={event => event.preventDefault()}>
      {copy && <button role="menuitem" type="button" disabled={copying} onClick={() => { close(); copy() }}>
        <CopyIcon {...icon} />{labels.copyText}
      </button>}
      {remove && <button role="menuitem" type="button" disabled={removing} className="one-comment-delete" onClick={() => { close(); remove() }}>
        <Trash2 {...icon} />{labels.delete}
      </button>}
    </div>}
  </div>
}

function Close({ label, onClose }: { label: string; onClose: () => void }) {
  return <button type="button" className="one-comment-close" aria-label={label} title={label}
    onClick={onClose}><XIcon {...icon} /></button>
}

/** Controlled new comment field for a host page or sheet. */
export function NoteCommentComposer({ labels, ...props }: {
  mentions: readonly NoteCommentPerson[]
  draft: NoteCommentDraft
  change: (next: NoteCommentDraft) => void
  send: () => void
  pending: boolean
  labels?: Partial<NoteCommentLabels>
}) {
  return <div className="one-comment-card">
    <Composer {...props} composing recipient="" labels={{ ...noteCommentLabels, ...labels }} />
  </div>
}

function Composer({ labels, draft, change, send, mentions, pending, composing, onClose, blocked, recipient }: {
  recipient: string
  labels: NoteCommentLabels; draft: NoteCommentDraft; change: (next: NoteCommentDraft) => void
  send: () => void; mentions: readonly NoteCommentPerson[]; pending: boolean; composing?: boolean; onClose?: () => void; blocked?: string
}) {
  const id = useId()
  const field = useRef<HTMLTextAreaElement>(null)
  const caret = useRef<number | null>(null)
  const selection = useRef<[number, number] | undefined>(undefined)
  const ime = useRef(false)
  const [end, setEnd] = useState(0)
  const [index, setIndex] = useState(0)
  const match = draft.body.slice(0, end).match(/(?:^|[^a-z0-9_])@([^@\s]*)$/i)
  const query = match?.[1]
  const options: NoteCommentPerson[] = []
  if (!pending && query !== undefined) {
    const needle = query.toLowerCase()
    for (const person of mentions) {
      if (person.name.toLowerCase().includes(needle)) options.push(person)
      if (options.length === 20) break
    }
  }
  const selected = index < options.length ? index : 0
  const hint = draft.mentions?.some(m => mentions.some(p => p.id === m.id && p.kind === "assistant"))
  const placeholder = composing ? labels.comment : labels.reply.replace("{name}", () => recipient)
  useLayoutEffect(() => {
    const el = field.current!
    // React's synthetic beforeinput skips some native deletions and pastes.
    const remember = () => { selection.current = [el.selectionStart, el.selectionEnd] }
    el.addEventListener("beforeinput", remember)
    return () => el.removeEventListener("beforeinput", remember)
  }, [])
  useLayoutEffect(() => {
    const el = field.current!
    el.focus({ preventScroll: true })
    if (el.ownerDocument.activeElement === el) return
    // A newly mounted layer can still be hidden until its first placement.
    const id = requestAnimationFrame(() => el.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(id)
  }, [])
  useLayoutEffect(() => {
    const el = field.current!
    el.style.height = "auto"
    el.style.height = el.scrollHeight + "px"
    if (caret.current !== null) {
      el.setSelectionRange(caret.current, caret.current)
      caret.current = null
    }
  }, [draft])
  useLayoutEffect(() => {
    const option = field.current?.ownerDocument.getElementById(id + selected)
    const list = option?.parentElement
    if (!option || !list) return
    const bounds = field.current!.getBoundingClientRect()
    list.style.top = bounds.top < list.offsetHeight + 16 && bounds.bottom < innerHeight / 2 ? "100%" : ""
    list.style.bottom = list.style.top ? "auto" : ""
    const bottom = option.offsetTop + option.offsetHeight
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
  }, [id, selected, options.length])
  function choose(person: NoteCommentPerson) {
    const start = end - query!.length - 1
    caret.current = start + person.name.length + 2
    change(insertCommentMention(draft, start, end, person))
    setEnd(0)
    // Replacing the value cancels a composition without a compositionend event.
    ime.current = false
    field.current?.focus({ preventScroll: true })
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (ime.current || composingKey(event)) {
      event.stopPropagation()
      return
    }
    if (event.shiftKey) return
    if (options.length && ["Escape", "ArrowDown", "ArrowUp", "Enter", "Tab"].includes(event.key)) {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === "Escape") setEnd(0)
      else if (event.key === "Enter" || event.key === "Tab") choose(options[selected])
      else setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length)
    } else if (event.key === "Enter") {
      event.preventDefault()
      if (!pending && !blocked && draft.body.trim()) send()
    }
  }
  return <div className="one-comment-composer">
    {options.length > 0 && <div className="one-comment-menu" id={id} role="listbox" aria-label={labels.mentions}>
      {options.map((person, i) => <div key={person.id} id={id + i} role="option" aria-selected={i === selected}
        onMouseDown={event => event.preventDefault()} onClick={() => choose(person)}>
        <Avatar person={person} /><span className="one-comment-name">{person.name}</span>
      </div>)}
    </div>}
    <div className="one-comment-field">
      <textarea ref={field} aria-label={placeholder} placeholder={placeholder} rows={1} readOnly={pending}
        aria-autocomplete="list" aria-controls={options.length ? id : undefined}
        aria-activedescendant={options.length ? id + selected : undefined}
        aria-describedby={hint ? id + "hint" : undefined}
        value={draft.body} onChange={event => {
          change(editCommentDraft(draft, event.currentTarget.value, selection.current, (event.nativeEvent as InputEvent).inputType))
          selection.current = undefined
          setEnd(event.currentTarget.selectionStart)
          setIndex(0)
        }} onSelect={event => {
          const { selectionStart, selectionEnd } = event.currentTarget
          setEnd(selectionStart === selectionEnd ? selectionStart : 0)
        }} onBlur={() => { ime.current = false; setEnd(0) }} onKeyDown={keyDown}
        onCompositionStart={() => { ime.current = true }} onCompositionEnd={() => { ime.current = false }} />
      {composing && onClose && <Close label={labels.close} onClose={onClose} />}
      <button type="button" className="one-comment-send" data-corner-shape="round" aria-label={labels.send}
        title={blocked || labels.send} disabled={pending || !!blocked || !draft.body.trim()}
        onClick={() => { if (!ime.current) send() }}><ArrowUp {...icon} /></button>
    </div>
    {hint && <div className="one-comment-status" id={id + "hint"}>{labels.assistantHint}</div>}
  </div>
}

// Retain a failed action's identity, never a stale host callback, draft or permission.
type Action = { kind: "send" | "resolve" | "reopen" }
  | { kind: "delete" | "stop" | "retry" | "replace" | "copy" | "copyText"; id: string }

export function NoteCommentCard(props: NoteCommentCardProps) {
  return <Card key={props.thread.id} {...props} />
}

function Card(props: NoteCommentCardProps) {
  const { thread, capabilities, status, active = true, composing, onActivate, onClose, drafts } = props
  const labels = { ...noteCommentLabels, ...props.labels }
  const draftId = composing ? "new" : thread.id
  const [draft, setDraft] = useState<NoteCommentDraft>(() => {
    const saved = drafts?.get(draftId)
    return saved ? { body: saved.body, ...(saved.mentions && { mentions: saved.mentions }) } : { body: "" }
  })
  const [pending, setPending] = useState<Action[]>([])
  const [failed, setFailed] = useState<Action>()
  const [copied, setCopied] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  const reasonId = useId()
  const entries = useRef<HTMLDivElement>(null)
  const resolution = thread.resolved ? "reopen" : "resolve"
  const reason = status === "attached" ? undefined : labels[status]
  const canComment = capabilities.comment && !thread.resolved && (!composing || !!thread.range)
  const canReplace = capabilities.applySuggestion && props.applySuggestion
  const canResolve = capabilities.resolve && props[resolution]
  const last = thread.comments.at(-1)
  const previous = useRef(last?.id)
  useLayoutEffect(() => {
    if (active && !canComment && onClose) card.current?.focus({ preventScroll: true })
  }, [active, canComment, !!onClose])
  useLayoutEffect(() => {
    const el = entries.current
    if (el && last?.id !== previous.current) el.scrollTop = el.scrollHeight
    previous.current = last?.id
  }, [last?.id])
  useLayoutEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])

  function busy(kind: Action["kind"], id?: string) {
    return pending.some(a => a.kind === kind && (!("id" in a) || a.id === id))
  }
  function change(next: NoteCommentDraft) {
    setDraft(next)
    const value = composing && thread.range ? { ...next, range: drafts?.get(draftId)?.range ?? thread.range } : next
    drafts?.set(draftId, next.body.trim() ? value : undefined)
    if (failed?.kind === "send") setFailed(undefined)
  }
  function discard() {
    change({ body: "" })
    if (composing) (props.onDiscard ?? onClose)?.()
    else card.current?.querySelector("textarea")?.focus({ preventScroll: true })
  }
  async function run(action: Action) {
    if (busy(action.kind, "id" in action ? action.id : undefined)) return
    if (failed?.kind === action.kind) setFailed(undefined)
    setCopied(false)
    setPending(actions => [...actions, action])
    try {
      const { kind } = action
      if (kind === "send") {
        if (!canComment || !draft.body.trim() || composing && status !== "attached") return
        card.current?.querySelector("textarea")?.focus({ preventScroll: true })
        const range = composing && props.getRange ? props.getRange() : thread.range
        if (composing && !range) return setFailed(action)
        const id = composing ? await props.create(range!, draft) : await props.reply(thread.id, draft)
        // The note may have been closed and edited again while the request ran.
        if (drafts) {
          const current = drafts.get(draftId)
          if (current?.body !== draft.body || JSON.stringify(current.mentions) !== JSON.stringify(draft.mentions)) return
          drafts.set(draftId, undefined)
        }
        if (!card.current?.isConnected) return
        setDraft({ body: "" })
        if (composing && card.current.dataset.active === "false") props.onDiscard?.()
        else if (composing && typeof id === "string" && props.onCreated) props.onCreated(id)
        else if (composing) onClose?.()
      } else if (kind === "resolve" || kind === "reopen") {
        if (kind !== resolution || !canResolve) return
        await canResolve(thread.id)
        if (kind === "resolve") onClose?.()
      } else if ("id" in action) {
        const entry = thread.comments.find(e => e.id === action.id)
        if (!entry) return
        if (kind === "delete" && (entry.canDelete ?? capabilities.delete)) await props.delete?.(entry)
        if (kind === "stop" && capabilities.comment && entry.state === "working") await props.stop?.(entry)
        if (kind === "retry" && capabilities.comment && canAskAgain(entry.state)) await props.retry?.(entry)
        if (kind === "replace" && canReplace && status === "attached" && entry.suggestion &&
          await canReplace(thread.id, entry) === false) setFailed(action)
        if (kind === "copy" || kind === "copyText") {
          const text = kind === "copy" ? entry.suggestion?.text : entry.body
          if (!text) return
          await navigator.clipboard.writeText(text)
          setCopied(true)
        }
      }
    } catch {
      setFailed(action)
    } finally {
      setPending(actions => actions.filter(a => a !== action))
    }
  }

  return <div className="one-comment-card" data-active={active} ref={card} tabIndex={active ? -1 : undefined}
    role="group" aria-label={labels.comment} onKeyDown={event => {
    if (event.key === "Escape" && active && onClose && !composingKey(event)) {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
  }}>
    {!active ? <Preview thread={thread} labels={labels} reason={reason} onActivate={onActivate}
      draft={draft.body.trim() ? draft : undefined} /> : <>
      {reason && <div className="one-comment-status" id={reasonId}>
        {reason}
        {thread.range?.quote && <div className="one-comment-quote">{thread.range.quote}</div>}
      </div>}
      {!thread.comments.length && onClose && (!composing || !canComment) && <Close label={labels.close} onClose={onClose} />}
      {!!thread.comments.length && <div className="one-comment-entries" ref={entries}
        role="log" aria-live="polite" aria-relevant="additions text" aria-label={labels.comment}>
        {thread.comments.map((entry, i) => {
          const { id, state, suggestion } = entry
          return <div className="one-comment-entry" key={id}>
            <div className="one-comment-head">
              <Author entry={entry} labels={labels} />
              {i === 0 && canResolve && <button type="button" aria-label={labels[resolution]}
                title={labels[resolution]} disabled={busy(resolution)} onClick={() => run({ kind: resolution })}>
                {thread.resolved ? <RotateCcw {...icon} /> : <Check {...icon} />}
              </button>}
              <Menu labels={labels} copying={busy("copyText", id)} removing={busy("delete", id)}
                copy={entry.body ? () => run({ kind: "copyText", id }) : undefined}
                remove={(entry.canDelete ?? capabilities.delete) && props.delete ? () => run({ kind: "delete", id }) : undefined} />
              {i === 0 && !composing && onClose && <Close label={labels.close} onClose={onClose} />}
            </div>
            {entry.body && <div className="one-comment-body">{body(entry)}</div>}
            {state && <div className="one-comment-status">
              {labels[state]}{state === "failed" && entry.reason && <> {entry.reason}</>}
              {capabilities.comment && state === "working" && props.stop &&
                <button type="button" disabled={busy("stop", id)} onClick={() => run({ kind: "stop", id })}>{labels.stop}</button>}
              {capabilities.comment && canAskAgain(state) && props.retry &&
                <button type="button" disabled={busy("retry", id)} onClick={() => run({ kind: "retry", id })}>
                  {state === "failed" ? labels.retry : labels.askAgain}
                </button>}
            </div>}
            {suggestion && <>
              <div className="one-comment-quote">{suggestion.text}</div>
              <div className="one-comment-tools">
                {canReplace && <button type="button" disabled={busy("replace", id) || status !== "attached"} title={reason}
                  aria-describedby={reason ? reasonId : undefined}
                  onClick={() => run({ kind: "replace", id })}>{labels.replace}</button>}
                <button type="button" disabled={busy("copy", id) || !suggestion.text}
                  onClick={() => run({ kind: "copy", id })}>{labels.copy}</button>
              </div>
            </>}
          </div>
        })}
      </div>}
      {canComment && <Composer labels={labels} recipient={thread.comments[0]?.author?.name ?? labels.deletedAccount}
        draft={draft} change={change} send={() => run({ kind: "send" })} mentions={props.mentions} pending={busy("send")}
        composing={composing} blocked={composing ? reason : undefined} onClose={onClose} />}
      {!canComment && !!draft.body.trim() && <DraftPreview draft={draft} labels={labels} />}
      {!!draft.body.trim() && <div className="one-comment-status one-comment-discard">
        <button type="button" aria-label={labels.discard} disabled={busy("send")} onClick={discard}>{labels.discard}</button>
      </div>}
      {failed && <div role="alert" className="one-comment-status">
        {labels.error}<button type="button" disabled={failed.kind === "replace" && status !== "attached"}
          onClick={() => run(failed)}>{labels.retry}</button>
      </div>}
      <div role="status" className="one-comment-status">{copied && labels.copied}</div>
    </>}
  </div>
}
