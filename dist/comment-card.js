"use client";

// src/comment-card.tsx
import { ArrowUp, Check, CopyIcon, Ellipsis, RotateCcw, Trash2, XIcon } from "@phil8-li/open-icon-library/react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  commentParts,
  editCommentDraft,
  insertCommentMention
} from "./comment-model.js";
import { NOTE_ICON_SIZE, NOTE_ICON_STROKE } from "./editor-ui.js";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
var icon = { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE };
var relative = new Intl.RelativeTimeFormat("en", { style: "narrow" });
var composingKey = ({ nativeEvent }) => nativeEvent.isComposing || nativeEvent.keyCode === 229;
var noteCommentLabels = {
  comment: "Comment",
  reply: "Reply to {name}",
  deletedAccount: "Deleted account",
  send: "Send",
  close: "Close",
  more: "More actions",
  resolve: "Resolve",
  resolved: "Resolved",
  reopen: "Reopen",
  delete: "Delete",
  copyText: "Copy text",
  copied: "Copied",
  showMore: "Show more",
  mentions: "Mentions",
  assistantHint: "The assistant will answer here.",
  working: "Working\u2026",
  sending: "Sending\u2026",
  stop: "Stop",
  failed: "The reply failed.",
  stopped: "Stopped",
  idle: "Not started",
  askAgain: "Ask again",
  retry: "Try again",
  replace: "Replace",
  copy: "Copy",
  error: "That didn\u2019t work.",
  changed: "The original text changed",
  detached: "Detached",
  draft: "Draft",
  discard: "Discard",
  relativeTime(date) {
    const minutes = Math.floor((Date.now() - date.getTime()) / 6e4);
    if (minutes < 1) return "Just now";
    if (minutes < 60) return relative.format(-minutes, "minute");
    if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), "hour");
    return relative.format(-Math.floor(minutes / 1440), "day");
  }
};
function Avatar({ person }) {
  return /* @__PURE__ */ jsx("span", { className: "one-comment-avatar", "aria-hidden": "true", "data-corner-shape": "round", children: person.avatar ?? person.name.trim().match(/^./u)?.[0].toUpperCase() });
}
function Author({ entry, labels }) {
  const date = new Date(entry.createdAt);
  const author = entry.author ?? { name: labels.deletedAccount };
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx(Avatar, { person: author }),
    /* @__PURE__ */ jsx("span", { className: "one-comment-name", title: author.name, children: author.name }),
    Number.isFinite(date.getTime()) && /* @__PURE__ */ jsx("time", { dateTime: entry.createdAt, title: date.toLocaleString(), children: labels.relativeTime(date) })
  ] });
}
function canAskAgain(state) {
  return state === "failed" || state === "stopped" || state === "idle";
}
function body(entry) {
  return commentParts(entry).map((part, i) => part.id ? /* @__PURE__ */ jsx("span", { className: "one-comment-mention", children: part.text }, i) : part.text);
}
function DraftPreview({ draft, labels }) {
  return /* @__PURE__ */ jsxs("span", { className: "one-comment-draft", children: [
    /* @__PURE__ */ jsx("span", { className: "one-comment-status", children: labels.draft }),
    /* @__PURE__ */ jsx("span", { className: "one-comment-body", children: body(draft) })
  ] });
}
function Preview({ thread, labels, reason, onActivate, draft }) {
  const first = thread.comments[0];
  const text = useRef(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = text.current;
    if (!el) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [first?.body]);
  return /* @__PURE__ */ jsxs("button", { type: "button", className: "one-comment-preview", onClick: onActivate, children: [
    thread.resolved && /* @__PURE__ */ jsx("span", { className: "one-comment-status", children: labels.resolved }),
    reason && /* @__PURE__ */ jsxs("span", { className: "one-comment-status", children: [
      reason,
      thread.range?.quote && /* @__PURE__ */ jsx("span", { className: "one-comment-quote", children: thread.range.quote })
    ] }),
    first ? /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx("span", { className: "one-comment-head", children: /* @__PURE__ */ jsx(Author, { entry: first, labels }) }),
      /* @__PURE__ */ jsxs("span", { ref: text, className: "one-comment-body", children: [
        body(first),
        !first.body && (first.state ? labels[first.state] : first.suggestion?.text)
      ] }),
      (clipped || thread.comments.length > 1 || first.suggestion) && /* @__PURE__ */ jsx("span", { className: "one-comment-more", children: labels.showMore })
    ] }) : !draft && labels.comment,
    draft && /* @__PURE__ */ jsx(DraftPreview, { draft, labels })
  ] });
}
function Menu({ labels, remove, copy, copying, removing }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const menu = useRef(null);
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    const el = menu.current;
    if (!open || !el) return;
    const card = el.offsetParent;
    const button = trigger.current.getBoundingClientRect();
    const above = button.top - card.getBoundingClientRect().top - card.clientTop + card.scrollTop;
    const end = card.scrollTop + card.clientHeight;
    const below = above + button.height + 4;
    const fits = getComputedStyle(card).overflowY === "visible" || below + el.offsetHeight <= end;
    el.style.top = (fits ? below : Math.max(card.scrollTop, above - el.offsetHeight - 4)) + "px";
    el.querySelector("button:enabled")?.focus({ preventScroll: true });
  }, [open]);
  if (!copy && !remove) return null;
  return /* @__PURE__ */ jsxs("div", { className: "one-comment-actions", onBlur: (event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }, onKeyDown: (event) => {
    if (!open || composingKey(event)) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const buttons = Array.from(menu.current.querySelectorAll("button:enabled"));
      if (!buttons.length) return;
      const index = buttons.indexOf(event.target);
      buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
    }
  }, children: [
    /* @__PURE__ */ jsx(
      "button",
      {
        type: "button",
        title: labels.more,
        "aria-label": labels.more,
        ref: trigger,
        "aria-haspopup": "menu",
        "aria-expanded": open,
        onClick: () => setOpen(!open),
        children: /* @__PURE__ */ jsx(Ellipsis, { ...icon })
      }
    ),
    open && /* @__PURE__ */ jsxs(
      "div",
      {
        role: "menu",
        "aria-label": labels.more,
        ref: menu,
        className: "one-comment-menu",
        onMouseDown: (event) => event.preventDefault(),
        children: [
          copy && /* @__PURE__ */ jsxs("button", { role: "menuitem", type: "button", disabled: copying, onClick: () => {
            close();
            copy();
          }, children: [
            /* @__PURE__ */ jsx(CopyIcon, { ...icon }),
            labels.copyText
          ] }),
          remove && /* @__PURE__ */ jsxs("button", { role: "menuitem", type: "button", disabled: removing, className: "one-comment-delete", onClick: () => {
            close();
            remove();
          }, children: [
            /* @__PURE__ */ jsx(Trash2, { ...icon }),
            labels.delete
          ] })
        ]
      }
    )
  ] });
}
function Close({ label, onClose }) {
  return /* @__PURE__ */ jsx(
    "button",
    {
      type: "button",
      className: "one-comment-close",
      "aria-label": label,
      title: label,
      onClick: onClose,
      children: /* @__PURE__ */ jsx(XIcon, { ...icon })
    }
  );
}
function NoteCommentComposer({ labels, ...props }) {
  return /* @__PURE__ */ jsx("div", { className: "one-comment-card", children: /* @__PURE__ */ jsx(Composer, { ...props, composing: true, recipient: "", labels: { ...noteCommentLabels, ...labels } }) });
}
function Composer({ labels, draft, change, send, mentions, pending, composing, onClose, blocked, recipient }) {
  const id = useId();
  const field = useRef(null);
  const caret = useRef(null);
  const selection = useRef(void 0);
  const ime = useRef(false);
  const [end, setEnd] = useState(0);
  const [index, setIndex] = useState(0);
  const match = draft.body.slice(0, end).match(/(?:^|[^a-z0-9_])@([^@\s]*)$/i);
  const query = match?.[1];
  const options = [];
  if (!pending && query !== void 0) {
    const needle = query.toLowerCase();
    for (const person of mentions) {
      if (person.name.toLowerCase().includes(needle)) options.push(person);
      if (options.length === 20) break;
    }
  }
  const selected = index < options.length ? index : 0;
  const hint = draft.mentions?.some((m) => mentions.some((p) => p.id === m.id && p.kind === "assistant"));
  const placeholder = composing ? labels.comment : labels.reply.replace("{name}", () => recipient);
  useLayoutEffect(() => {
    const el = field.current;
    const remember = () => {
      selection.current = [el.selectionStart, el.selectionEnd];
    };
    el.addEventListener("beforeinput", remember);
    return () => el.removeEventListener("beforeinput", remember);
  }, []);
  useLayoutEffect(() => {
    const el = field.current;
    el.focus({ preventScroll: true });
    if (el.ownerDocument.activeElement === el) return;
    const id2 = requestAnimationFrame(() => el.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id2);
  }, []);
  useLayoutEffect(() => {
    const el = field.current;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
    if (caret.current !== null) {
      el.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  }, [draft]);
  useLayoutEffect(() => {
    const option = field.current?.ownerDocument.getElementById(id + selected);
    const list = option?.parentElement;
    if (!option || !list) return;
    const bounds = field.current.getBoundingClientRect();
    list.style.top = bounds.top < list.offsetHeight + 16 && bounds.bottom < innerHeight / 2 ? "100%" : "";
    list.style.bottom = list.style.top ? "auto" : "";
    const bottom = option.offsetTop + option.offsetHeight;
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [id, selected, options.length]);
  function choose(person) {
    const start = end - query.length - 1;
    caret.current = start + person.name.length + 2;
    change(insertCommentMention(draft, start, end, person));
    setEnd(0);
    ime.current = false;
    field.current?.focus({ preventScroll: true });
  }
  function keyDown(event) {
    if (ime.current || composingKey(event)) {
      event.stopPropagation();
      return;
    }
    if (event.shiftKey) return;
    if (options.length && ["Escape", "ArrowDown", "ArrowUp", "Enter", "Tab"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") setEnd(0);
      else if (event.key === "Enter" || event.key === "Tab") choose(options[selected]);
      else setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!pending && !blocked && draft.body.trim()) send();
    }
  }
  return /* @__PURE__ */ jsxs("div", { className: "one-comment-composer", children: [
    options.length > 0 && /* @__PURE__ */ jsx("div", { className: "one-comment-menu", id, role: "listbox", "aria-label": labels.mentions, children: options.map((person, i) => /* @__PURE__ */ jsxs(
      "div",
      {
        id: id + i,
        role: "option",
        "aria-selected": i === selected,
        onMouseDown: (event) => event.preventDefault(),
        onClick: () => choose(person),
        children: [
          /* @__PURE__ */ jsx(Avatar, { person }),
          /* @__PURE__ */ jsx("span", { className: "one-comment-name", children: person.name })
        ]
      },
      person.id
    )) }),
    /* @__PURE__ */ jsxs("div", { className: "one-comment-field", children: [
      /* @__PURE__ */ jsx(
        "textarea",
        {
          ref: field,
          "aria-label": placeholder,
          placeholder,
          rows: 1,
          readOnly: pending,
          "aria-autocomplete": "list",
          "aria-controls": options.length ? id : void 0,
          "aria-activedescendant": options.length ? id + selected : void 0,
          "aria-describedby": hint ? id + "hint" : void 0,
          value: draft.body,
          onChange: (event) => {
            change(editCommentDraft(draft, event.currentTarget.value, selection.current, event.nativeEvent.inputType));
            selection.current = void 0;
            setEnd(event.currentTarget.selectionStart);
            setIndex(0);
          },
          onSelect: (event) => {
            const { selectionStart, selectionEnd } = event.currentTarget;
            setEnd(selectionStart === selectionEnd ? selectionStart : 0);
          },
          onBlur: () => {
            ime.current = false;
            setEnd(0);
          },
          onKeyDown: keyDown,
          onCompositionStart: () => {
            ime.current = true;
          },
          onCompositionEnd: () => {
            ime.current = false;
          }
        }
      ),
      composing && onClose && /* @__PURE__ */ jsx(Close, { label: labels.close, onClose }),
      /* @__PURE__ */ jsx(
        "button",
        {
          type: "button",
          className: "one-comment-send",
          "data-corner-shape": "round",
          "aria-label": labels.send,
          title: blocked || labels.send,
          disabled: pending || !!blocked || !draft.body.trim(),
          onClick: () => {
            if (!ime.current) send();
          },
          children: /* @__PURE__ */ jsx(ArrowUp, { ...icon })
        }
      )
    ] }),
    hint && /* @__PURE__ */ jsx("div", { className: "one-comment-status", id: id + "hint", children: labels.assistantHint })
  ] });
}
function NoteCommentCard(props) {
  return /* @__PURE__ */ jsx(Card, { ...props }, props.thread.id);
}
function Card(props) {
  const { thread, capabilities, status, active = true, composing, onActivate, onClose, drafts } = props;
  const labels = { ...noteCommentLabels, ...props.labels };
  const draftId = composing ? "new" : thread.id;
  const [draft, setDraft] = useState(() => {
    const saved = drafts?.get(draftId);
    return saved ? { body: saved.body, ...saved.mentions && { mentions: saved.mentions } } : { body: "" };
  });
  const [pending, setPending] = useState([]);
  const [failed, setFailed] = useState();
  const [copied, setCopied] = useState(false);
  const card = useRef(null);
  const reasonId = useId();
  const entries = useRef(null);
  const resolution = thread.resolved ? "reopen" : "resolve";
  const reason = status === "attached" ? void 0 : labels[status];
  const canComment = capabilities.comment && !thread.resolved && (!composing || !!thread.range);
  const canReplace = capabilities.applySuggestion && props.applySuggestion;
  const canResolve = capabilities.resolve && props[resolution];
  const last = thread.comments.at(-1);
  const previous = useRef(last?.id);
  useLayoutEffect(() => {
    if (active && !canComment && onClose) card.current?.focus({ preventScroll: true });
  }, [active, canComment, !!onClose]);
  useLayoutEffect(() => {
    const el = entries.current;
    if (el && last?.id !== previous.current) el.scrollTop = el.scrollHeight;
    previous.current = last?.id;
  }, [last?.id]);
  useLayoutEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  function busy(kind, id) {
    return pending.some((a) => a.kind === kind && (!("id" in a) || a.id === id));
  }
  function change(next) {
    setDraft(next);
    const value = composing && thread.range ? { ...next, range: drafts?.get(draftId)?.range ?? thread.range } : next;
    drafts?.set(draftId, next.body.trim() ? value : void 0);
    if (failed?.kind === "send") setFailed(void 0);
  }
  function discard() {
    change({ body: "" });
    if (composing) (props.onDiscard ?? onClose)?.();
    else card.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }
  async function run(action) {
    if (busy(action.kind, "id" in action ? action.id : void 0)) return;
    if (failed?.kind === action.kind) setFailed(void 0);
    setCopied(false);
    setPending((actions) => [...actions, action]);
    try {
      const { kind } = action;
      if (kind === "send") {
        if (!canComment || !draft.body.trim() || composing && status !== "attached") return;
        card.current?.querySelector("textarea")?.focus({ preventScroll: true });
        const range = composing && props.getRange ? props.getRange() : thread.range;
        if (composing && !range) return setFailed(action);
        const id = composing ? await props.create(range, draft) : await props.reply(thread.id, draft);
        if (drafts) {
          const current = drafts.get(draftId);
          if (current?.body !== draft.body || JSON.stringify(current.mentions) !== JSON.stringify(draft.mentions)) return;
          drafts.set(draftId, void 0);
        }
        if (!card.current?.isConnected) return;
        setDraft({ body: "" });
        if (composing && card.current.dataset.active === "false") props.onDiscard?.();
        else if (composing && typeof id === "string" && props.onCreated) props.onCreated(id);
        else if (composing) onClose?.();
      } else if (kind === "resolve" || kind === "reopen") {
        if (kind !== resolution || !canResolve) return;
        await canResolve(thread.id);
        if (kind === "resolve") onClose?.();
      } else if ("id" in action) {
        const entry = thread.comments.find((e) => e.id === action.id);
        if (!entry) return;
        if (kind === "delete" && (entry.canDelete ?? capabilities.delete)) await props.delete?.(entry);
        if (kind === "stop" && capabilities.comment && entry.state === "working") await props.stop?.(entry);
        if (kind === "retry" && capabilities.comment && canAskAgain(entry.state)) await props.retry?.(entry);
        if (kind === "replace" && canReplace && status === "attached" && entry.suggestion && await canReplace(thread.id, entry) === false) setFailed(action);
        if (kind === "copy" || kind === "copyText") {
          const text = kind === "copy" ? entry.suggestion?.text : entry.body;
          if (!text) return;
          await navigator.clipboard.writeText(text);
          setCopied(true);
        }
      }
    } catch {
      setFailed(action);
    } finally {
      setPending((actions) => actions.filter((a) => a !== action));
    }
  }
  return /* @__PURE__ */ jsx(
    "div",
    {
      className: "one-comment-card",
      "data-active": active,
      ref: card,
      tabIndex: active ? -1 : void 0,
      role: "group",
      "aria-label": labels.comment,
      onKeyDown: (event) => {
        if (event.key === "Escape" && active && onClose && !composingKey(event)) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      },
      children: !active ? /* @__PURE__ */ jsx(
        Preview,
        {
          thread,
          labels,
          reason,
          onActivate,
          draft: draft.body.trim() ? draft : void 0
        }
      ) : /* @__PURE__ */ jsxs(Fragment, { children: [
        reason && /* @__PURE__ */ jsxs("div", { className: "one-comment-status", id: reasonId, children: [
          reason,
          thread.range?.quote && /* @__PURE__ */ jsx("div", { className: "one-comment-quote", children: thread.range.quote })
        ] }),
        !thread.comments.length && onClose && (!composing || !canComment) && /* @__PURE__ */ jsx(Close, { label: labels.close, onClose }),
        !!thread.comments.length && /* @__PURE__ */ jsx(
          "div",
          {
            className: "one-comment-entries",
            ref: entries,
            role: "log",
            "aria-live": "polite",
            "aria-relevant": "additions text",
            "aria-label": labels.comment,
            children: thread.comments.map((entry, i) => {
              const { id, state, suggestion } = entry;
              return /* @__PURE__ */ jsxs("div", { className: "one-comment-entry", children: [
                /* @__PURE__ */ jsxs("div", { className: "one-comment-head", children: [
                  /* @__PURE__ */ jsx(Author, { entry, labels }),
                  i === 0 && canResolve && /* @__PURE__ */ jsx(
                    "button",
                    {
                      type: "button",
                      "aria-label": labels[resolution],
                      title: labels[resolution],
                      disabled: busy(resolution),
                      onClick: () => run({ kind: resolution }),
                      children: thread.resolved ? /* @__PURE__ */ jsx(RotateCcw, { ...icon }) : /* @__PURE__ */ jsx(Check, { ...icon })
                    }
                  ),
                  /* @__PURE__ */ jsx(
                    Menu,
                    {
                      labels,
                      copying: busy("copyText", id),
                      removing: busy("delete", id),
                      copy: entry.body ? () => run({ kind: "copyText", id }) : void 0,
                      remove: (entry.canDelete ?? capabilities.delete) && props.delete ? () => run({ kind: "delete", id }) : void 0
                    }
                  ),
                  i === 0 && !composing && onClose && /* @__PURE__ */ jsx(Close, { label: labels.close, onClose })
                ] }),
                entry.body && /* @__PURE__ */ jsx("div", { className: "one-comment-body", children: body(entry) }),
                state && /* @__PURE__ */ jsxs("div", { className: "one-comment-status", children: [
                  labels[state],
                  state === "failed" && entry.reason && /* @__PURE__ */ jsxs(Fragment, { children: [
                    " ",
                    entry.reason
                  ] }),
                  capabilities.comment && state === "working" && props.stop && /* @__PURE__ */ jsx("button", { type: "button", disabled: busy("stop", id), onClick: () => run({ kind: "stop", id }), children: labels.stop }),
                  capabilities.comment && canAskAgain(state) && props.retry && /* @__PURE__ */ jsx("button", { type: "button", disabled: busy("retry", id), onClick: () => run({ kind: "retry", id }), children: state === "failed" ? labels.retry : labels.askAgain })
                ] }),
                suggestion && /* @__PURE__ */ jsxs(Fragment, { children: [
                  /* @__PURE__ */ jsx("div", { className: "one-comment-quote", children: suggestion.text }),
                  /* @__PURE__ */ jsxs("div", { className: "one-comment-tools", children: [
                    canReplace && /* @__PURE__ */ jsx(
                      "button",
                      {
                        type: "button",
                        disabled: busy("replace", id) || status !== "attached",
                        title: reason,
                        "aria-describedby": reason ? reasonId : void 0,
                        onClick: () => run({ kind: "replace", id }),
                        children: labels.replace
                      }
                    ),
                    /* @__PURE__ */ jsx(
                      "button",
                      {
                        type: "button",
                        disabled: busy("copy", id) || !suggestion.text,
                        onClick: () => run({ kind: "copy", id }),
                        children: labels.copy
                      }
                    )
                  ] })
                ] })
              ] }, id);
            })
          }
        ),
        canComment && /* @__PURE__ */ jsx(
          Composer,
          {
            labels,
            recipient: thread.comments[0]?.author?.name ?? labels.deletedAccount,
            draft,
            change,
            send: () => run({ kind: "send" }),
            mentions: props.mentions,
            pending: busy("send"),
            composing,
            blocked: composing ? reason : void 0,
            onClose
          }
        ),
        !canComment && !!draft.body.trim() && /* @__PURE__ */ jsx(DraftPreview, { draft, labels }),
        !!draft.body.trim() && /* @__PURE__ */ jsx("div", { className: "one-comment-status one-comment-discard", children: /* @__PURE__ */ jsx("button", { type: "button", "aria-label": labels.discard, disabled: busy("send"), onClick: discard, children: labels.discard }) }),
        failed && /* @__PURE__ */ jsxs("div", { role: "alert", className: "one-comment-status", children: [
          labels.error,
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              disabled: failed.kind === "replace" && status !== "attached",
              onClick: () => run(failed),
              children: labels.retry
            }
          )
        ] }),
        /* @__PURE__ */ jsx("div", { role: "status", className: "one-comment-status", children: copied && labels.copied })
      ] })
    }
  );
}
export {
  NoteCommentCard,
  NoteCommentComposer,
  noteCommentLabels
};
