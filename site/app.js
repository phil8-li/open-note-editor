// Open Note Editor — Landing Page Runtime (zero dependencies, MIT).
// Keeps the initial bundle completely free of React / BlockNote / ProseMirror;
// lazily imports ./playground.css and ./playground.js to hydrate the unified
// peeking editor sheet without layout jump.

const reducedMq = window.matchMedia("(prefers-reduced-motion: reduce)");
const liveStatus = document.getElementById("live-status");

function announce(message) {
  if (!liveStatus) return;
  liveStatus.textContent = "";
  requestAnimationFrame(() => {
    liveStatus.textContent = message;
  });
}

const fontsReady = document.fonts ? document.fonts.ready.catch(() => {}) : Promise.resolve();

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

// ---------- Always-Visible Top Bar Hairline on Scroll ----------
const nav = document.getElementById("site-nav");
const heroTitle = document.getElementById("hero-title");
const navHome = document.getElementById("nav-home");
const footerTopLink = document.getElementById("footer-top-link");

let navScrolled = false;
let scrollRaf = 0;

function updateNav() {
  scrollRaf = 0;
  if (!nav) return;
  const next = window.scrollY > 8;
  if (next !== navScrolled) {
    navScrolled = next;
    nav.dataset.scrolled = next ? "true" : "false";
  }
}

function requestNavUpdate() {
  if (!scrollRaf) scrollRaf = requestAnimationFrame(updateNav);
}

window.addEventListener("scroll", requestNavUpdate, { passive: true });
updateNav();

function scrollToTop(event) {
  event.preventDefault();
  window.scrollTo({ top: 0, behavior: reducedMq.matches ? "auto" : "smooth" });
  if (heroTitle) {
    heroTitle.setAttribute("tabindex", "-1");
    heroTitle.focus({ preventScroll: true });
  }
}

if (navHome) navHome.addEventListener("click", scrollToTop);
if (footerTopLink) footerTopLink.addEventListener("click", scrollToTop);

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

// ---------- Code-Split Unified Peeking Playground Hydration ----------
const pgMount = document.getElementById("playground-mount");
let pgStarted = false;
const pendingMountOpts = {
  focusOnMount: false,
  initialLang: "en",
  triggerFormat: false,
  triggerRejection: false,
};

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
      mod.mountPlayground(pgMount, { ...pendingMountOpts });
    }
  } catch {
    pgStarted = false;
    const note = document.createElement("p");
    note.className = "pg-noscript";
    note.innerHTML = 'Could not load the embedded editor. <a class="inline-link" href="./demo/">Open the full-screen demo</a>.';
    pgMount.appendChild(note);
  }
}

// Pre-hydration interactive hooks on the SSR-painted sheet so early clicks feel instant.
const ssrRoot = document.getElementById("pg-ssr");
if (ssrRoot) {
  const ssrRejectBtn = document.getElementById("ssr-reject-btn");
  const ssrRejectBanner = document.getElementById("ssr-reject-banner");
  const ssrRejectDismiss = document.getElementById("ssr-reject-dismiss");

  if (ssrRejectBtn && ssrRejectBanner) {
    ssrRejectBtn.addEventListener("click", () => {
      const next = ssrRejectBanner.hidden;
      ssrRejectBanner.hidden = !next;
      ssrRejectBtn.setAttribute("aria-expanded", next ? "true" : "false");
      pendingMountOpts.triggerRejection = next;
      if (next) announce("Rejected rewrite: cannot to can't failed exact-text check.");
      void loadPlayground();
    });
  }
  if (ssrRejectDismiss && ssrRejectBanner && ssrRejectBtn) {
    ssrRejectDismiss.addEventListener("click", () => {
      ssrRejectBanner.hidden = true;
      ssrRejectBtn.setAttribute("aria-expanded", "false");
      pendingMountOpts.triggerRejection = false;
    });
  }
  const ssrFormat = ssrRoot.querySelector('[data-ssr-action="format"]');
  if (ssrFormat) {
    ssrFormat.addEventListener("click", () => {
      pendingMountOpts.triggerFormat = true;
      void loadPlayground();
    });
  }
  for (const langBtn of ssrRoot.querySelectorAll("[data-ssr-lang]")) {
    langBtn.addEventListener("click", () => {
      const lang = langBtn.dataset.ssrLang === "zh" ? "zh" : "en";
      pendingMountOpts.initialLang = lang;
      for (const b of ssrRoot.querySelectorAll("[data-ssr-lang]")) {
        b.setAttribute("aria-pressed", b === langBtn ? "true" : "false");
      }
      void loadPlayground();
    });
  }
  const ssrFocus = ssrRoot.querySelector("[data-ssr-focus]");
  if (ssrFocus) {
    ssrFocus.addEventListener("pointerdown", () => {
      pendingMountOpts.focusOnMount = true;
      void loadPlayground();
    }, { once: true });
  }
}

for (const trigger of document.querySelectorAll("[data-load-playground]")) {
  trigger.addEventListener("click", () => { void loadPlayground(); });
}

// Start hydrating after first paint so the SSR hero renders unblocked while
// the peeking live NoteEditor becomes interactive immediately.
if ("requestIdleCallback" in window) {
  window.requestIdleCallback(() => { void loadPlayground(); }, { timeout: 220 });
} else {
  setTimeout(() => { void loadPlayground(); }, 60);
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

// Hero "Copy install tarball" CTA button
const heroCopyBtn = document.getElementById("hero-copy-install");
if (heroCopyBtn) {
  let resetTimer = 0;
  heroCopyBtn.addEventListener("click", async () => {
    const text = heroCopyBtn.dataset.copyText || "";
    if (!text) return;
    const ok = await copyText(text);
    if (!ok) return;
    clearTimeout(resetTimer);
    heroCopyBtn.classList.add("is-copied");
    announce("Copied npm install tarball command to clipboard.");
    resetTimer = setTimeout(() => {
      heroCopyBtn.classList.remove("is-copied");
    }, 1800);
  });
}

// ---------- Deferred Cookieless Marketing Tracking (Post-Load) ----------
const loadTrack = () => {
  const mod = [".", "track.js"].join("/");
  import(mod).then((m) => m.initTracking?.()).catch(() => {});
};
if (document.readyState === "complete") loadTrack();
else window.addEventListener("load", loadTrack, { once: true });
