// Open Note Editor — Landing Page Runtime (zero dependencies, MIT).
// Keeps the initial hero critical path lean; dynamically loads ./playground.css
// and ./playground.js only when #playground nears the viewport or is invoked.

import { mountShader } from "./family-shader.js";
import { FOOTER_STRATA_SPOTLIGHT_FRAG, HERO_INK_STRATA_FRAG } from "./shader.js";

const reducedMq = window.matchMedia("(prefers-reduced-motion: reduce)");
const narrowMq = window.matchMedia("(max-width: 640px)");
const stackedFooterMq = window.matchMedia("(max-width: 1120px)");
const liveStatus = document.getElementById("live-status");

function announce(message) {
  if (!liveStatus) return;
  liveStatus.textContent = "";
  requestAnimationFrame(() => {
    liveStatus.textContent = message;
  });
}

function readToken(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function activePalette() {
  return {
    colorA: readToken("--accent-fill"),
    colorB: readToken("--accent"),
    bg: readToken("--bg"),
  };
}

// ---------- Keyboard Tab instant scroll ----------
window.addEventListener("keydown", (event) => {
  if (event.key === "Tab") {
    document.documentElement.style.scrollBehavior = "auto";
  }
}, { passive: true });

const restoreSmooth = () => {
  if (!reducedMq.matches) {
    document.documentElement.style.scrollBehavior = "";
  }
};
window.addEventListener("pointerdown", restoreSmooth, { passive: true });
window.addEventListener("wheel", restoreSmooth, { passive: true });

// ---------- WebGL Shaders (Hero immediate, Footer deferred) ----------
const pal = activePalette();
const heroShader = mountShader({
  host: document.getElementById("hero-shader"),
  fragment: HERO_INK_STRATA_FRAG,
  ...pal,
  intensity: 0.42,
  isDark: true,
  angle: 0.28,
  defer: false,
  stillTime: 4.8,
  pointerTarget: document.getElementById("top"),
});

const footerShader = mountShader({
  host: document.getElementById("footer-shader"),
  fragment: FOOTER_STRATA_SPOTLIGHT_FRAG,
  ...pal,
  intensity: 0.54,
  isDark: true,
  mode: 0,
  angle: 0.30,
  defer: true,
  stillTime: 7.2,
  pointerTarget: document.getElementById("footer"),
});

// Synchronized hero reveal barrier (fonts + shader ready, capped so slow GPUs never stall).
const fontsReady = document.fonts ? document.fonts.ready.catch(() => {}) : Promise.resolve();
const capReady = new Promise((resolve) => setTimeout(resolve, 420));
Promise.race([Promise.all([fontsReady, heroShader.ready]), capReady]).then(() => {
  document.documentElement.classList.add("hero-ready");
});

// ---------- Post-Hero Sticky Nav ----------
const nav = document.getElementById("site-nav");
const heroEl = document.getElementById("top");
const footerEl = document.getElementById("footer");
const heroTitle = document.getElementById("hero-title");
const navHome = document.getElementById("nav-home");

let navShown = false;
function updateNav() {
  if (!nav || !heroEl || !footerEl) return;
  const heroBottom = heroEl.getBoundingClientRect().bottom;
  const footerTop = footerEl.getBoundingClientRect().top;
  const pastHero = navShown ? heroBottom <= 140 : heroBottom <= 108;
  const beforeFooter = footerTop > 64;
  const next = pastHero && beforeFooter;
  if (next !== navShown) {
    navShown = next;
    nav.dataset.visible = next ? "true" : "false";
    nav.inert = !next;
  }
}

if (navHome && heroTitle) {
  navHome.addEventListener("click", (event) => {
    event.preventDefault();
    window.scrollTo({ top: 0, behavior: reducedMq.matches ? "auto" : "smooth" });
    heroTitle.setAttribute("tabindex", "-1");
    heroTitle.focus({ preventScroll: true });
  });
}

// ---------- Hero Cycling Typographic Pill ----------
const PHRASES = ["block notes", "AI formatting", "voice drafts", "agent pipelines"];
const tokenBtn = document.getElementById("hero-token");
const tokenLabel = document.getElementById("hero-token-label");
const tokenPause = document.getElementById("token-pause");

if (tokenBtn && tokenLabel) {
  let phraseIndex = 0;
  let userPaused = false;
  let hoverPaused = false;
  let heroVisible = true;
  let cycleTimer = 0;
  let swapTimer = 0;

  function measurePhraseWidth(text) {
    const probe = document.createElement("span");
    const cs = getComputedStyle(tokenBtn);
    probe.style.position = "fixed";
    probe.style.top = "-9999px";
    probe.style.left = "-9999px";
    probe.style.visibility = "hidden";
    probe.style.pointerEvents = "none";
    probe.style.display = "inline-flex";
    probe.style.alignItems = "center";
    probe.style.boxSizing = "border-box";
    probe.style.whiteSpace = "nowrap";
    probe.style.fontFamily = cs.fontFamily;
    probe.style.fontSize = cs.fontSize;
    probe.style.fontWeight = cs.fontWeight;
    probe.style.fontStyle = cs.fontStyle;
    probe.style.fontStretch = cs.fontStretch;
    probe.style.fontFeatureSettings = cs.fontFeatureSettings;
    probe.style.fontVariationSettings = cs.fontVariationSettings;
    probe.style.letterSpacing = cs.letterSpacing;
    probe.style.lineHeight = cs.lineHeight;
    probe.style.paddingTop = cs.paddingTop;
    probe.style.paddingRight = cs.paddingRight;
    probe.style.paddingBottom = cs.paddingBottom;
    probe.style.paddingLeft = cs.paddingLeft;
    probe.style.borderLeftWidth = cs.borderLeftWidth;
    probe.style.borderRightWidth = cs.borderRightWidth;
    probe.style.borderTopWidth = cs.borderTopWidth;
    probe.style.borderBottomWidth = cs.borderBottomWidth;
    probe.style.borderStyle = "solid";
    probe.textContent = text;
    document.body.appendChild(probe);
    const rectW = Math.ceil(probe.getBoundingClientRect().width);
    const scrollW = Math.ceil(probe.scrollWidth);
    probe.remove();
    const measured = Math.max(rectW, scrollW);
    const floor = Math.ceil(parseFloat(cs.fontSize || "34") * 2.5);
    return measured > floor ? measured + 2 : 0;
  }

  function syncTokenWidth(text, immediate) {
    const w = measurePhraseWidth(text);
    if (!w) {
      tokenBtn.style.width = "";
      return;
    }
    if (immediate) {
      const prev = tokenBtn.style.transition;
      tokenBtn.style.transition = "none";
      tokenBtn.style.width = `${w}px`;
      void tokenBtn.offsetWidth;
      tokenBtn.style.transition = prev;
    } else {
      tokenBtn.style.width = `${w}px`;
    }
  }

  function setPhrase(nextIndex) {
    phraseIndex = (nextIndex + PHRASES.length) % PHRASES.length;
    const nextText = PHRASES[phraseIndex];
    clearTimeout(swapTimer);
    if (reducedMq.matches) {
      tokenLabel.textContent = nextText;
      tokenBtn.style.width = "";
      return;
    }
    syncTokenWidth(nextText, false);
    tokenBtn.classList.add("is-swapping");
    swapTimer = setTimeout(() => {
      tokenLabel.textContent = nextText;
      tokenBtn.classList.remove("is-swapping");
    }, 150);
  }

  function scheduleCycle() {
    clearTimeout(cycleTimer);
    if (reducedMq.matches || userPaused || hoverPaused || !heroVisible || document.hidden) return;
    cycleTimer = setTimeout(() => {
      setPhrase(phraseIndex + 1);
      scheduleCycle();
    }, 3900);
  }

  fontsReady.then(() => {
    if (!reducedMq.matches) syncTokenWidth(PHRASES[phraseIndex], true);
    scheduleCycle();
  });

  window.addEventListener("resize", () => {
    if (!reducedMq.matches) syncTokenWidth(PHRASES[phraseIndex], true);
    else tokenBtn.style.width = "";
  }, { passive: true });

  tokenBtn.addEventListener("click", () => {
    setPhrase(phraseIndex + 1);
    scheduleCycle();
  });
  tokenBtn.addEventListener("pointerenter", () => { hoverPaused = true; clearTimeout(cycleTimer); });
  tokenBtn.addEventListener("pointerleave", () => { hoverPaused = false; scheduleCycle(); });
  tokenBtn.addEventListener("focus", () => { hoverPaused = true; clearTimeout(cycleTimer); });
  tokenBtn.addEventListener("blur", () => { hoverPaused = false; scheduleCycle(); });

  if (tokenPause) {
    tokenPause.addEventListener("click", () => {
      userPaused = !userPaused;
      tokenPause.setAttribute("aria-pressed", userPaused ? "true" : "false");
      tokenPause.setAttribute("aria-label", userPaused ? "Play cycling headline phrases" : "Pause cycling headline phrases");
      announce(userPaused ? "Headline phrase cycling paused." : "Headline phrase cycling resumed.");
      scheduleCycle();
    });
  }

  document.addEventListener("visibilitychange", scheduleCycle);
  reducedMq.addEventListener("change", () => {
    if (reducedMq.matches) {
      clearTimeout(cycleTimer);
      tokenBtn.style.width = "";
    } else {
      syncTokenWidth(PHRASES[phraseIndex], true);
      scheduleCycle();
    }
  });

  if (heroEl && "IntersectionObserver" in window) {
    new IntersectionObserver((entries) => {
      heroVisible = Boolean(entries[0]?.isIntersecting);
      scheduleCycle();
    }, { threshold: 0.1 }).observe(heroEl);
  }
}

// ---------- Hero Preview Sheet (Raw / Formatted) ----------
const heroSheet = document.getElementById("hero-sheet");
const hsRaw = document.getElementById("hs-raw");
const hsFormatted = document.getElementById("hs-formatted");
const hsBadge = document.getElementById("hs-badge");
const hsButtons = [...document.querySelectorAll("[data-hs-mode]")];
const hsUndo = document.getElementById("hs-undo-btn");

function setHeroSheetMode(mode) {
  if (!heroSheet || !hsRaw || !hsFormatted) return;
  const isFormatted = mode === "formatted";
  heroSheet.dataset.state = mode;
  hsRaw.hidden = isFormatted;
  hsFormatted.hidden = !isFormatted;
  if (hsBadge) hsBadge.textContent = isFormatted ? "0 words altered" : "Raw draft";
  for (const btn of hsButtons) {
    btn.setAttribute("aria-pressed", btn.dataset.hsMode === mode ? "true" : "false");
  }
}

for (const btn of hsButtons) {
  btn.addEventListener("click", () => setHeroSheetMode(btn.dataset.hsMode));
}
if (hsUndo) {
  hsUndo.addEventListener("click", () => setHeroSheetMode("raw"));
}

// ---------- Scroll-Linked Hero Sheet Flatten + Footer 3-Layer Parallax ----------
const heroPivot = document.getElementById("hero-sheet-pivot");
const footerSheetWrap = document.getElementById("footer-sheet-wrap");
const footerTweak = document.getElementById("footer-tweak");
const footerBand = document.getElementById("footer-band");

let scrollRaf = 0;
function updateScrollLinked() {
  scrollRaf = 0;
  updateNav();

  if (reducedMq.matches) {
    if (heroPivot) heroPivot.style.transform = "";
    if (footerSheetWrap) footerSheetWrap.style.transform = "";
    if (footerTweak) footerTweak.style.transform = "";
    if (footerBand) footerBand.style.transform = "";
    return;
  }

  // Hero tilted-to-flat editorial sheet (0deg at rest >= 0.985 for razor-sharp text).
  if (heroPivot) {
    if (narrowMq.matches) {
      heroPivot.style.transform = "";
    } else {
      const p = Math.max(0, Math.min(1, window.scrollY / 380));
      if (p >= 0.985) {
        heroPivot.style.transform = "none";
      } else {
        const ease = 1 - Math.pow(1 - p, 2.2);
        const tilt = (1 - ease) * 10.5;
        const scale = 0.972 + ease * 0.028;
        heroPivot.style.transform = `rotateX(${tilt.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
      }
    }
  }

  // Footer 3-layer scroll parallax (settling cleanly to 0px at page bottom).
  if (footerEl && footerSheetWrap && footerTweak && footerBand) {
    if (stackedFooterMq.matches) {
      footerSheetWrap.style.transform = "";
      footerTweak.style.transform = "";
      footerBand.style.transform = "";
    } else {
      const rect = footerEl.getBoundingClientRect();
      const vh = window.innerHeight || 900;
      const denom = Math.max(1, rect.height);
      const p = Math.max(0, Math.min(1, (vh - rect.top) / denom));
      if (p >= 0.994 || rect.top >= vh) {
        footerSheetWrap.style.transform = p >= 0.994 ? "none" : "translateY(42px)";
        footerTweak.style.transform = p >= 0.994 ? "none" : "translateY(-22px)";
        footerBand.style.transform = p >= 0.994 ? "none" : "translateY(28px)";
      } else {
        const lag = 1 - p;
        footerSheetWrap.style.transform = `translateY(${(lag * 42).toFixed(1)}px)`;
        footerTweak.style.transform = `translateY(${(-lag * 22).toFixed(1)}px)`;
        footerBand.style.transform = `translateY(${(lag * 28).toFixed(1)}px)`;
      }
    }
  }
}

function requestScrollUpdate() {
  if (!scrollRaf) scrollRaf = requestAnimationFrame(updateScrollLinked);
}

window.addEventListener("scroll", requestScrollUpdate, { passive: true });
window.addEventListener("resize", requestScrollUpdate, { passive: true });
reducedMq.addEventListener("change", requestScrollUpdate);
updateScrollLinked();

// ---------- Fail-Open Scroll Reveals ----------
const reveals = [...document.querySelectorAll(".reveal")];
if (reveals.length) {
  const show = (el) => el.classList.add("is-visible");
  if (reducedMq.matches || !("IntersectionObserver" in window)) {
    reveals.forEach(show);
  } else {
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          show(entry.target);
          io.unobserve(entry.target);
        }
      }
    }, { threshold: 0.05, rootMargin: "0px 0px -24px 0px" });
    for (const el of reveals) {
      if (el.getBoundingClientRect().top < window.innerHeight * 0.96) show(el);
      else io.observe(el);
    }
    setTimeout(() => {
      reveals.forEach(show);
      io.disconnect();
    }, 2500);
  }
}

// ---------- Lazy Code-Split Playground Mount ----------
const pgMount = document.getElementById("playground-mount");
let pgStarted = false;

function ensurePlaygroundCss() {
  if (document.getElementById("playground-styles")) return Promise.resolve();
  return new Promise((resolve) => {
    const link = document.createElement("link");
    link.id = "playground-styles";
    link.rel = "stylesheet";
    link.href = "./playground.css";
    link.onload = () => resolve();
    link.onerror = () => resolve();
    const siteStyles = document.getElementById("site-styles");
    if (siteStyles && siteStyles.parentNode) {
      siteStyles.parentNode.insertBefore(link, siteStyles);
    } else {
      document.head.appendChild(link);
    }
  });
}

async function loadPlayground() {
  if (pgStarted || !pgMount) return;
  pgStarted = true;
  try {
    const [, mod] = await Promise.all([ensurePlaygroundCss(), import("./playground.js")]);
    if (typeof mod.mountPlayground === "function") {
      mod.mountPlayground(pgMount);
    }
  } catch {
    pgStarted = false;
    pgMount.innerHTML = `<p class="pg-noscript">Could not load the embedded editor. <a class="inline-link" href="./demo/">Open the full-screen demo</a>.</p>`;
  }
}

for (const trigger of document.querySelectorAll("[data-load-playground]")) {
  trigger.addEventListener("click", () => { void loadPlayground(); });
}

if (location.hash === "#playground") {
  void loadPlayground();
} else if (pgMount && "IntersectionObserver" in window) {
  const pgIo = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) {
      pgIo.disconnect();
      void loadPlayground();
    }
  }, { rootMargin: "360px 0px", threshold: 0.01 });
  pgIo.observe(pgMount);
} else {
  void loadPlayground();
}

// ---------- Capability Tabs (Roving Focus + Sliding Pill) ----------
const tablist = document.querySelector("#cap-switcher [role='tablist']");
const tabs = tablist ? [...tablist.querySelectorAll("[role='tab']")] : [];
const pill = document.getElementById("cap-pill");

function placePill(tab, immediate) {
  if (!pill || !tablist || !tab) return;
  const x = tab.offsetLeft;
  const scale = tab.offsetWidth / 100;
  if (immediate || reducedMq.matches) {
    const prev = pill.style.transition;
    pill.style.transition = "none";
    pill.style.transform = `translateX(${x}px) scaleX(${scale})`;
    pill.style.opacity = "1";
    void pill.offsetWidth;
    pill.style.transition = prev;
  } else {
    pill.style.transform = `translateX(${x}px) scaleX(${scale})`;
    pill.style.opacity = "1";
  }
}

function selectTab(target, focusTab) {
  for (const tab of tabs) {
    const active = tab === target;
    tab.setAttribute("aria-selected", active ? "true" : "false");
    tab.tabIndex = active ? 0 : -1;
    const panelId = tab.getAttribute("aria-controls");
    const panel = panelId ? document.getElementById(panelId) : null;
    if (panel) panel.hidden = !active;
  }
  placePill(target, false);
  if (focusTab) target.focus();
}

if (tablist && tabs.length) {
  for (const tab of tabs) {
    tab.addEventListener("click", () => selectTab(tab, false));
  }
  tablist.addEventListener("keydown", (event) => {
    const current = tabs.indexOf(document.activeElement);
    if (current < 0) return;
    let next = -1;
    if (event.key === "ArrowRight") next = (current + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (current - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    if (next >= 0) {
      event.preventDefault();
      selectTab(tabs[next], true);
    }
  });
  const activeTab = tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0];
  fontsReady.then(() => placePill(activeTab, true));
  window.addEventListener("resize", () => {
    const cur = tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0];
    placePill(cur, true);
  }, { passive: true });
}

// Tab 1: Validator toggle
const valValid = document.getElementById("val-segments-valid");
const valInvalid = document.getElementById("val-segments-invalid");
const valOutcome = document.getElementById("val-outcome");
const valStatus = document.getElementById("val-status");
const valDetail = document.getElementById("val-detail");
const valBtns = [...document.querySelectorAll("[data-val-case]")];

for (const btn of valBtns) {
  btn.addEventListener("click", () => {
    const isValid = btn.dataset.valCase === "valid";
    for (const b of valBtns) b.setAttribute("aria-pressed", b === btn ? "true" : "false");
    if (valValid) valValid.hidden = !isValid;
    if (valInvalid) valInvalid.hidden = isValid;
    if (valOutcome) valOutcome.dataset.valid = isValid ? "true" : "false";
    if (valStatus) valStatus.textContent = isValid ? "Accepted — exact match" : "Rejected — text mismatch";
    if (valDetail) {
      valDetail.innerHTML = isValid
        ? "Marks slice via native <code>body.content.cut</code>, splits obey <code>Intl.Segmenter</code> graphemes, and the edit lands in one <code>closeHistory</code> transaction."
        : "Changing <code>cannot</code> to <code>can't</code> fails <code>segments.map(s =&gt; s.text).join(&quot;&quot;) === source.text</code>. The document stays untouched.";
    }
  });
}

// Tab 2: Transition sweep specimen
const trStage = document.getElementById("cap-tr-stage");
const trTiming = document.getElementById("cap-tr-timing");
const trReplay = document.getElementById("cap-tr-replay");
const trBtns = [...document.querySelectorAll("[data-tr-preset]")];
const TR_META = {
  "siri-wave": "Default preset: siri-wave (980 ms / 680 ms)",
  gemini: "Preset: gemini (920 ms / 640 ms)",
  blueprint: "Preset: blueprint (900 ms / 640 ms)",
};

function triggerSweep(el) {
  if (!el || reducedMq.matches) return;
  el.classList.remove("is-sweeping");
  void el.offsetWidth;
  el.classList.add("is-sweeping");
}

for (const btn of trBtns) {
  btn.addEventListener("click", () => {
    const preset = btn.dataset.trPreset;
    for (const b of trBtns) b.setAttribute("aria-pressed", b === btn ? "true" : "false");
    if (trStage && preset) {
      trStage.dataset.preset = preset;
      triggerSweep(trStage);
    }
    if (trTiming && preset && TR_META[preset]) trTiming.textContent = TR_META[preset];
  });
}
if (trReplay) {
  trReplay.addEventListener("click", () => triggerSweep(trStage));
}

// Tab 3: Fast-justify specimen
const fjSpecimen = document.getElementById("fj-specimen");
const fjMeta = document.getElementById("fj-meta");
const fjBtns = [...document.querySelectorAll("[data-fj-mode]")];
const FJ_META = {
  left: "Mode: left — ragged-right baseline with zero inter-word stretch.",
  "fast-justify": "Mode: fast-justify — inline ProseMirror decorations only; preserves caret, selection, IME composition, and Undo.",
  "native-justify": "Mode: native-justify — standard CSS text-align: justify without cross-line balancing or <34em fallback.",
};

for (const btn of fjBtns) {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.fjMode;
    for (const b of fjBtns) b.setAttribute("aria-pressed", b === btn ? "true" : "false");
    if (fjSpecimen && mode) fjSpecimen.dataset.mode = mode;
    if (fjMeta && mode && FJ_META[mode]) fjMeta.textContent = FJ_META[mode];
  });
}

// ---------- Start Card 2 Command Toggle ----------
const cmdInstall = document.getElementById("cmd-headless-install");
const cmdClone = document.getElementById("cmd-headless-clone");
const cmdBtns = [...document.querySelectorAll("[data-cmd-mode]")];
for (const btn of cmdBtns) {
  btn.addEventListener("click", () => {
    const isInstall = btn.dataset.cmdMode === "install";
    for (const b of cmdBtns) b.setAttribute("aria-pressed", b === btn ? "true" : "false");
    if (cmdInstall) cmdInstall.hidden = !isInstall;
    if (cmdClone) cmdClone.hidden = isInstall;
  });
}

// ---------- Copy Buttons ----------
async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback.
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

for (const btn of document.querySelectorAll("[data-copy]")) {
  let resetTimer = 0;
  const origLabel = btn.getAttribute("aria-label") || "Copy to clipboard";
  btn.addEventListener("click", async () => {
    const box = btn.closest(".path-cmd, .hl-code-wrap");
    if (!box) return;
    const cmdNodes = [...box.querySelectorAll(".t-cmd, .t-cont")];
    const text = cmdNodes.length
      ? cmdNodes
        .map((n) => (n.classList.contains("t-cont") ? "  " : "") + n.textContent.trim())
        .filter((line) => line.trim() && !line.trim().startsWith("#"))
        .join("\n")
      : (box.querySelector("pre code")?.textContent || "").trim();
    if (!text) return;
    const ok = await copyText(text);
    if (!ok) return;
    clearTimeout(resetTimer);
    btn.classList.add("is-copied");
    btn.setAttribute("aria-label", "Copied");
    announce("Copied to clipboard.");
    resetTimer = setTimeout(() => {
      btn.classList.remove("is-copied");
      btn.setAttribute("aria-label", origLabel);
    }, 1600);
  });
}

// ---------- Footer Interactive Inspector ("Try it on this page") ----------
const footerSheet = document.getElementById("footer-sheet");
const fsDocMode = document.getElementById("fs-doc-mode");
const outTransition = document.getElementById("out-transition");
const outAccent = document.getElementById("out-accent");
const outJustify = document.getElementById("out-justify");
const outSheet = document.getElementById("out-sheet");
const ftReplay = document.getElementById("ft-replay");

const TRANSITION_LABELS = { "siri-wave": "Siri Wave", gemini: "Gemini", blueprint: "Blueprint" };
const TRANSITION_MODES = { "siri-wave": 0, gemini: 1, blueprint: 2 };
const ACCENT_LABELS = { blue: "Signal Blue", cobalt: "Slate Cobalt", emerald: "Emerald Ink", amber: "Warm Amber" };

let ftTransition = "siri-wave";
let ftJustify = "fast-justify";

function syncFooterDocLabel() {
  if (!fsDocMode) return;
  const jLabel = ftJustify === "fast-justify" ? "Fast-justify" : "Left";
  fsDocMode.textContent = `${TRANSITION_LABELS[ftTransition]} · ${jLabel}`;
}

for (const input of document.querySelectorAll('input[name="ft-transition"]')) {
  input.addEventListener("change", () => {
    if (!input.checked) return;
    ftTransition = input.value;
    if (footerSheet) {
      footerSheet.dataset.preset = ftTransition;
      triggerSweep(footerSheet);
    }
    if (outTransition) outTransition.textContent = TRANSITION_LABELS[ftTransition] || ftTransition;
    footerShader.setParams({ mode: TRANSITION_MODES[ftTransition] ?? 0 });
    syncFooterDocLabel();
    window.dispatchEvent(new CustomEvent("one:transition", { detail: ftTransition }));
  });
}

for (const input of document.querySelectorAll('input[name="ft-accent"]')) {
  input.addEventListener("change", () => {
    if (!input.checked) return;
    const key = input.value;
    const root = document.documentElement;
    if (key === "blue") root.removeAttribute("data-accent");
    else root.setAttribute("data-accent", key);
    if (outAccent) outAccent.textContent = ACCENT_LABELS[key] || key;
    const nextPal = activePalette();
    heroShader.setPalette(nextPal);
    footerShader.setPalette(nextPal);
  });
}

for (const input of document.querySelectorAll('input[name="ft-justify"]')) {
  input.addEventListener("change", () => {
    if (!input.checked) return;
    ftJustify = input.value;
    if (footerSheet) footerSheet.dataset.justify = ftJustify;
    if (outJustify) outJustify.textContent = ftJustify === "fast-justify" ? "Fast-justify" : "Left";
    syncFooterDocLabel();
    window.dispatchEvent(new CustomEvent("one:alignment", { detail: ftJustify }));
  });
}

for (const input of document.querySelectorAll('input[name="ft-sheet"]')) {
  input.addEventListener("change", () => {
    if (!input.checked) return;
    const tone = input.value;
    if (footerSheet) footerSheet.dataset.tone = tone;
    if (outSheet) outSheet.textContent = tone === "paper" ? "Paper" : "Dark";
    window.dispatchEvent(new CustomEvent("one:sheet-tone", { detail: tone }));
  });
}

if (ftReplay) {
  ftReplay.addEventListener("click", () => {
    triggerSweep(footerSheet);
    announce(`Replayed ${TRANSITION_LABELS[ftTransition]} sweep on footer sheet.`);
  });
}
