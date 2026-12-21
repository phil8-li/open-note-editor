"use client";

// src/lazy-component.tsx
import { lazy, Suspense, useSyncExternalStore } from "react";
import { jsx } from "react/jsx-runtime";
function lazyComponent(load) {
  let ready;
  let pending;
  const start = () => pending ??= load().then((component) => {
    ready = component;
    return { default: component };
  });
  const Lazy = lazy(start);
  const snapshot = () => ready ?? Lazy;
  function subscribe(notify) {
    let active = true;
    if (!ready) void start().then(() => {
      if (active) notify();
    }, () => {
    });
    return () => {
      active = false;
    };
  }
  function Deferred(props) {
    const Body = useSyncExternalStore(subscribe, snapshot, snapshot);
    return /* @__PURE__ */ jsx(Suspense, { fallback: null, children: /* @__PURE__ */ jsx(Body, { ...props }) });
  }
  Deferred.preload = () => {
    void start().catch(() => {
      pending = void 0;
    });
  };
  return Deferred;
}
export {
  lazyComponent
};
