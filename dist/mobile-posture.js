// src/mobile-posture.ts
import { useCallback, useEffect, useRef, useState } from "react";
var DEVICE_POSTURES = ["iphone-18-pro", "duo-closed", "duo-open", "desktop"];
var DEVICE_GEOMETRY = {
  "iphone-18-pro": { width: 402, height: 874, safeTop: 62, safeBottom: 34, corner: 62 },
  "duo-closed": { width: 466, height: 678, safeTop: 54, safeBottom: 24, corner: 46 },
  "duo-open": { width: 890, height: 626, safeTop: 24, safeBottom: 20, corner: 32, hinge: { start: 437, end: 453 } }
};
var POSTURE_QUERIES = [
  ["(horizontal-viewport-segments: 2)", "duo-open"],
  // min-height keeps a landscape iPhone (874×402, 956×440) out of the two-pane Duo layout; it stays a phone.
  ["(min-width: 820px) and (max-width: 1020px) and (min-height: 560px) and (max-height: 700px) and (pointer: coarse)", "duo-open"],
  ["(min-width: 430px) and (max-width: 560px) and (max-height: 740px)", "duo-closed"],
  ["(max-width: 767px)", "iphone-18-pro"],
  // A landscape iPhone keeps the phone chrome (and its safe-area handling) rather than desktop.
  ["(pointer: coarse) and (max-width: 1020px) and (max-height: 559px)", "iphone-18-pro"]
];
function isDevicePosture(value) {
  return typeof value === "string" && DEVICE_POSTURES.includes(value);
}
function detectDevicePosture(env) {
  if (isDevicePosture(env.explicit)) return env.explicit;
  for (const [query, posture] of POSTURE_QUERIES) {
    if (env.matches(query)) return posture;
  }
  return "desktop";
}
var pixels = (value) => {
  if (value == null || value.trim() === "") return void 0;
  const number = Number(value.replace(/px$/u, ""));
  return Number.isFinite(number) && number >= 0 && number <= 2e3 ? Math.round(number) : void 0;
};
function parsePostureParams(search) {
  const params = new URLSearchParams(search);
  const out = {};
  const posture = params.get("posture");
  if (isDevicePosture(posture)) out.posture = posture;
  const theme = params.get("theme");
  if (theme === "light" || theme === "dark") out.theme = theme;
  const safeTop = pixels(params.get("sat"));
  if (safeTop !== void 0) out.safeTop = safeTop;
  const safeBottom = pixels(params.get("sab"));
  if (safeBottom !== void 0) out.safeBottom = safeBottom;
  const keyboard = pixels(params.get("kbd"));
  if (keyboard !== void 0) out.keyboard = keyboard;
  return out;
}
function applyPostureParams(params, root) {
  if (params.posture) {
    if (params.posture === "desktop") delete root.dataset.devicePosture;
    else root.dataset.devicePosture = params.posture;
    root.dataset.postureSource = "explicit";
  }
  if (params.theme && root.classList) root.classList.toggle("dark", params.theme === "dark");
  if (params.safeTop !== void 0) root.style.setProperty("--mobile-safe-area-top", `${params.safeTop}px`);
  if (params.safeBottom !== void 0) root.style.setProperty("--mobile-safe-area-bottom", `${params.safeBottom}px`);
  if (params.keyboard !== void 0) {
    root.dataset.keyboardSource = "explicit";
    writeKeyboardInset(root, params.keyboard);
  }
}
function isPreviewMessage(data) {
  return typeof data === "object" && data !== null && data.type === "one-mobile-preview";
}
function previewParams(message) {
  const out = {};
  if (isDevicePosture(message.posture)) out.posture = message.posture;
  if (message.theme === "light" || message.theme === "dark") out.theme = message.theme;
  for (const key of ["safeTop", "safeBottom", "keyboard"]) {
    const value = message[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 2e3) out[key] = Math.round(value);
  }
  return out;
}
function hydratePostureFromQuery(win = globalThis.window) {
  if (!win?.document) return {};
  const params = parsePostureParams(win.location.search);
  if (Object.keys(params).length) applyPostureParams(params, win.document.documentElement);
  return params;
}
function keyboardInsetFrom(layoutHeight, viewport, threshold = 80) {
  if (!viewport || !Number.isFinite(layoutHeight)) return 0;
  if (viewport.scale !== void 0 && viewport.scale > 1.01) return 0;
  const inset = Math.round(layoutHeight - viewport.height - viewport.offsetTop);
  return inset >= threshold ? inset : 0;
}
function writeKeyboardInset(root, inset) {
  const px = Math.max(0, Math.round(inset));
  root.style.setProperty("--mobile-keyboard-inset", `${px}px`);
  if (px > 0) root.dataset.virtualKeyboard = "open";
  else delete root.dataset.virtualKeyboard;
}
var SCROLL_MINIMIZE_DEFAULTS = { down: 40, up: 16, title: 36 };
var initialScrollMinimizeState = (top = 0) => ({ minimized: false, scrolled: top >= SCROLL_MINIMIZE_DEFAULTS.title, anchor: top, last: top, direction: 0 });
function nextScrollMinimizeState(state, top, options = {}) {
  const { down, up, title } = { ...SCROLL_MINIMIZE_DEFAULTS, ...options };
  const y = Math.max(0, top);
  const scrolled = y >= title;
  const step = Math.sign(y - state.last);
  let { anchor, direction } = state;
  if (step !== 0 && step !== direction) {
    anchor = state.last;
    direction = step;
  }
  let minimized = state.minimized;
  if (y <= 4) minimized = false;
  else if (!minimized && direction > 0 && y - anchor > down) minimized = true;
  else if (minimized && direction < 0 && anchor - y > up) minimized = false;
  return { minimized, scrolled, anchor, last: y, direction };
}
var rootOf = () => typeof document === "undefined" ? null : document.documentElement;
var lastWritten;
function readPosture() {
  const root = rootOf();
  if (!root || typeof window === "undefined" || typeof window.matchMedia !== "function") return "desktop";
  const attribute = root.dataset.devicePosture;
  if (root.dataset.postureSource !== "explicit" && isDevicePosture(attribute) && attribute !== lastWritten) {
    root.dataset.postureSource = "explicit";
  }
  const explicit = root.dataset.postureSource === "explicit" ? attribute ?? "desktop" : null;
  return detectDevicePosture({ explicit, matches: (query) => window.matchMedia(query).matches });
}
function writePosture(posture) {
  const root = rootOf();
  if (!root || root.dataset.postureSource === "explicit") return;
  lastWritten = posture === "desktop" ? void 0 : posture;
  if (posture === "desktop") {
    if (root.dataset.devicePosture !== void 0) delete root.dataset.devicePosture;
  } else if (root.dataset.devicePosture !== posture) {
    root.dataset.devicePosture = posture;
  }
}
function subscribePosture(notify) {
  const root = rootOf();
  if (!root || typeof window.matchMedia !== "function") return () => {
  };
  const lists = POSTURE_QUERIES.map(([query]) => window.matchMedia(query));
  const onChange = () => notify();
  for (const list of lists) list.addEventListener?.("change", onChange);
  const observer = new MutationObserver(() => {
    const value = root.dataset.devicePosture;
    if (root.dataset.postureSource !== "explicit" && value !== lastWritten) root.dataset.postureSource = "explicit";
    notify();
  });
  observer.observe(root, { attributes: true, attributeFilter: ["data-device-posture", "data-posture-source"] });
  window.addEventListener("resize", onChange);
  return () => {
    for (const list of lists) list.removeEventListener?.("change", onChange);
    observer.disconnect();
    window.removeEventListener("resize", onChange);
  };
}
function useDevicePosture() {
  const [posture, setPosture] = useState(readPosture);
  useEffect(() => {
    const update = () => setPosture(readPosture());
    update();
    return subscribePosture(update);
  }, []);
  useEffect(() => {
    writePosture(posture);
  }, [posture]);
  return posture;
}
function readKeyboard() {
  const root = rootOf();
  if (!root) return "0";
  return root.dataset.virtualKeyboard === "open" ? root.style.getPropertyValue("--mobile-keyboard-inset").trim() || "0" : "0";
}
function useVisualKeyboard(options = {}) {
  const { threshold = 80 } = options;
  useEffect(() => {
    const root = rootOf();
    const viewport = typeof window === "undefined" ? void 0 : window.visualViewport;
    if (!root || !viewport) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (root.dataset.keyboardSource === "explicit") return;
        writeKeyboardInset(root, keyboardInsetFrom(window.innerHeight, viewport, threshold));
      });
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [threshold]);
  const [value, setValue] = useState(readKeyboard);
  useEffect(() => {
    const update = () => setValue(readKeyboard());
    update();
    return subscribeKeyboard(update);
  }, []);
  const inset = Number.parseFloat(value) || 0;
  return { inset, open: inset > 0 };
}
function subscribeKeyboard(notify) {
  const root = rootOf();
  if (!root) return () => {
  };
  const observer = new MutationObserver(notify);
  observer.observe(root, { attributes: true, attributeFilter: ["data-virtual-keyboard", "style"] });
  return () => observer.disconnect();
}
function useScrollMinimize(target, options = {}) {
  const { enabled = true } = options;
  const thresholds = useRef(options);
  thresholds.current = options;
  const [state, setState] = useState(() => initialScrollMinimizeState());
  const stateRef = useRef(state);
  useEffect(() => {
    if (!enabled) return;
    const element = target?.current ?? null;
    const source = element ?? (typeof window === "undefined" ? null : window);
    if (!source) return;
    const read = () => element ? element.scrollTop : window.scrollY;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = nextScrollMinimizeState(stateRef.current, read(), thresholds.current);
        const previous = stateRef.current;
        stateRef.current = next;
        if (next.minimized !== previous.minimized || next.scrolled !== previous.scrolled) setState(next);
      });
    };
    stateRef.current = initialScrollMinimizeState(read());
    setState(stateRef.current);
    source.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      source.removeEventListener("scroll", onScroll);
    };
  }, [target, enabled]);
  const expand = useCallback(() => {
    const next = { ...stateRef.current, minimized: false, anchor: stateRef.current.last };
    stateRef.current = next;
    setState(next);
  }, []);
  return { minimized: enabled && state.minimized, scrolled: enabled && state.scrolled, expand };
}
export {
  DEVICE_GEOMETRY,
  DEVICE_POSTURES,
  POSTURE_QUERIES,
  SCROLL_MINIMIZE_DEFAULTS,
  applyPostureParams,
  detectDevicePosture,
  hydratePostureFromQuery,
  initialScrollMinimizeState,
  isDevicePosture,
  isPreviewMessage,
  keyboardInsetFrom,
  nextScrollMinimizeState,
  parsePostureParams,
  previewParams,
  useDevicePosture,
  useScrollMinimize,
  useVisualKeyboard,
  writeKeyboardInset
};
