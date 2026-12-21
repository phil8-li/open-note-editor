"use client"

import { lazy, Suspense, useSyncExternalStore, type ComponentType } from "react"

/** Warm a chunk without mounting the component. A warm first render must not suspend and lose focus. */
export function lazyComponent<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  let ready: ComponentType<Props> | undefined
  let pending: Promise<{ default: ComponentType<Props> }> | undefined
  const start = () => pending ??= load().then(component => {
    ready = component
    return { default: component }
  })
  const Lazy = lazy(start)
  // Don't wait out React's fallback throttle when a cold shortcut (e.g. Mod-K)
  // must focus a field as soon as its module arrives.
  const snapshot = () => ready ?? Lazy
  function subscribe(notify: () => void) {
    let active = true
    if (!ready) void start().then(() => { if (active) notify() }, () => {})
    return () => { active = false }
  }
  function Deferred(props: Props) {
    const Body = useSyncExternalStore(subscribe, snapshot, snapshot)
    return <Suspense fallback={null}><Body {...props} /></Suspense>
  }
  Deferred.preload = () => {
    // A speculative request can fail offline; let an actual open try again.
    void start().catch(() => { pending = undefined })
  }
  return Deferred
}
