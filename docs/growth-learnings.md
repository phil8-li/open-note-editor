# Growth Learnings — Open Note Editor

Durable marketing, conversion, and distribution ledger for [Open Note Editor](https://phil8-li.github.io/open-note-editor/) (`@phil8-li/open-note-editor`, MIT repository / MPL-2.0 BlockNote deps).

> **Zero-Product-Analytics Firewall:** All instrumentation in this document applies **strictly to the static marketing landing pages** (`site/index.html` and `site/compare/index.html`) via `site/track.js`. Zero tracking code may ever enter `src/`, `dist/`, `server/`, `examples/`, or `package.json#files`.

---

## 1. Funnel Math & Source of Truth

| Funnel Stage | Metric / Formula | Exact Events / Signals | Source of Truth |
| --- | --- | --- | --- |
| **Traffic by channel** | Visits segmented by first-touch channel & campaign | `source:<val>`, `campaign:<val>`, normalized page path `?utm_source=&utm_medium=&utm_campaign=&utm_content=` | GoatCounter |
| **Intent rate** | `engaged:30s / visits`, `scroll:50 / visits`, `demo:interaction / visits` | `engaged:30s` (cumulative visible time), `scroll:50`, `scroll:90`, `demo:interaction` (first action in `#playground` or `#cap-switcher`), plus `click:compare` and `click:docs` (`setup.md`, `llms.txt`, `llms-full.txt`, `index.md`, `/demo/`) | GoatCounter |
| **Activation rate** | `(copy:install-commands + copy:clone-commands + download:tarball + download:zip + download:dmg) / visits` | Primary activation: hero & `#start` tarball install copies (`copy:install-commands`), clone/test copies (`copy:clone-commands`), and direct archive downloads (`download:tarball`, `download:zip`, `download:dmg`). Secondary code engagement: `copy:snippet` (headless `agent-format.ts`). | GoatCounter |
| **Downstream proof** | Repo visits, unique cloners, top referrers, stars, forks, tarball fetches | `github.com/phil8-li/open-note-editor` Traffic & Insights + `click:github-repo` / `click:releases` outbound clicks | GitHub Insights |
| **Search & AI visibility** | Impressions, clicks, CTR, non-brand query rankings, AI citation checks | `sitemap.xml`, `llms.txt`, `llms-full.txt`, `setup.md`, `compare/` | Google Search Console (once connected) |

---

## 2. Standardized UTM Link Matrix

Base URL: `https://phil8-li.github.io/open-note-editor/`
Campaign naming pattern: `open-note-editor-launch-v1` (bump suffix per release or campaign). Replace `<post-id>` / `<hook-variant>` with a short lowercase slug (`<= 32` chars).

| Channel (`utm_source`) | `utm_medium` | `utm_campaign` | `utm_content` example | Ready-to-Use URL |
| --- | --- | --- | --- | --- |
| `x` | `social` | `open-note-editor-launch-v1` | `exact-text-rejection-clip` | `https://phil8-li.github.io/open-note-editor/?utm_source=x&utm_medium=social&utm_campaign=open-note-editor-launch-v1&utm_content=exact-text-rejection-clip` |
| `linkedin` | `social` | `open-note-editor-launch-v1` | `react19-block-editor-post` | `https://phil8-li.github.io/open-note-editor/?utm_source=linkedin&utm_medium=social&utm_campaign=open-note-editor-launch-v1&utm_content=react19-block-editor-post` |
| `hn` | `community` | `open-note-editor-launch-v1` | `show-hn-thread` | `https://phil8-li.github.io/open-note-editor/?utm_source=hn&utm_medium=community&utm_campaign=open-note-editor-launch-v1&utm_content=show-hn-thread` |
| `reddit` | `community` | `open-note-editor-launch-v1` | `reactjs-post` | `https://phil8-li.github.io/open-note-editor/?utm_source=reddit&utm_medium=community&utm_campaign=open-note-editor-launch-v1&utm_content=reactjs-post` |
| `ruanyifeng` | `newsletter` | `open-note-editor-launch-v1` | `weekly-issue` | `https://phil8-li.github.io/open-note-editor/?utm_source=ruanyifeng&utm_medium=newsletter&utm_campaign=open-note-editor-launch-v1&utm_content=weekly-issue` |
| `github_readme` | `referral` | `open-note-editor-launch-v1` | `readme-live-demo` | `https://phil8-li.github.io/open-note-editor/?utm_source=github_readme&utm_medium=referral&utm_campaign=open-note-editor-launch-v1&utm_content=readme-live-demo` |
| `directory` | `referral` | `open-note-editor-launch-v1` | `awesome-react-listing` | `https://phil8-li.github.io/open-note-editor/?utm_source=directory&utm_medium=referral&utm_campaign=open-note-editor-launch-v1&utm_content=awesome-react-listing` |

Comparison deep link template: append the same query string to `https://phil8-li.github.io/open-note-editor/compare/`.

---

## 3. Hard Judgment Rules

1. **Boldness bar (`>= 20%` relative activation lift):** Only ship conversion experiments expected to move primary activation by at least `+20%` relative (e.g., `5.0% -> >= 6.0%`). Skip cosmetic micro-tweaks (padding nudges, subtle color shifts, minor copy polish).
2. **One hypothesis per PR:** Every growth PR tests a single isolated change so wins and regressions remain cleanly attributable.
3. **Honest sample-size gate:** Wait **at least 7 full days** AND **at least 100 visits** (or **>= 30 primary conversion events**) before declaring `KEEP` or `REVERT`. Below that threshold, label the row `EARLY SIGNAL` and prioritize objective UX/friction fixes or distribution before concluding.
4. **Zero fabricated numbers:** Never invent metrics, extrapolate tiny samples, or back-fill missing telemetry. Mark uncollected data honestly as `PENDING`.
5. **Non-negotiable technical gates:** Every experiment PR must preserve the zero-product-analytics firewall (zero edits to `src/`, `dist/`, `server/`, `package.json#files`), keep `site/track.js < 3 KB`, keep `.site/app.js` within the 60 KiB hero budget, and pass `npm test`, `scripts/aeo-gen.mjs --check`, `scripts/build-site.mjs`, `scripts/check-site.mjs --only static`, `scripts/aeo-audit.mjs`, and `scripts/track-smoke.mjs`.

---

## 4. Experiment Ledger

| ID | Date | Lane (A:Conversion / B:Dist-AEO) | Channel/UTM | Hypothesis | Predicted Lift | PR URL | Target Metric | Window | Baseline | Result | Delta | Prediction Accuracy | Verdict (KEEP / REVERT / INCONCLUSIVE / EARLY SIGNAL) | Distilled Rule |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| EXP-000 | 2026-12-24 | B:Dist-AEO | All (`source:*`, `campaign:*`) | Phase 1 foundation: ship cookieless `site/track.js` (deferred post-load, DNT/GPC-aware, UTM-normalized), multi-size `site/favicon.ico`, deterministic `site/llms-full.txt`, Playwright smoke test, and growth ledger to establish trustworthy baseline measurement. | Foundation (enables measurement + single-file AI ingestion) | PENDING | Instrumentation health, AEO audit pass, baseline activation rate | Pre-launch baseline | PENDING OWNER GOATCOUNTER CODE | PENDING OWNER GOATCOUNTER CODE | N/A | N/A | PENDING OWNER GOATCOUNTER CODE | Measure real funnel conversion before running Lane A experiments; keep GoatCounter site code explicit and zero-network until owner enables it. |

---

## 5. Proven Rules, Do Not Repeat & Initial ICE-Ranked Experiment Queue

### Proven Rules
- **Post-load dynamic tracking preserves hero budget:** Deferring `site/track.js` (`< 3 KB`) via dynamic import after `window` `load` keeps `.site/app.js` free of tracking bytes and avoids render-blocking requests.
- **Generator-owned AEO artifacts prevent drift:** Emitting `llms-full.txt`, `llms.txt`, `compare/index.html`, and `sitemap.xml` from `scripts/aeo-gen.mjs` keeps human, crawler, and AI-agent surfaces 100% synchronized.

### Do Not Repeat
- Do not bundle analytics into `@phil8-li/open-note-editor` runtime entries (`src/`, `dist/`, `server/`) or leak `site/`/`docs/` into `package.json#files`.
- Do not run cosmetic micro-tweaks with `< 20%` expected relative lift when traffic is low.
- Do not call `KEEP` or `REVERT` before `>= 7` days and `>= 100` visits (or `>= 30` conversions).

### Initial ICE-Ranked Experiment Queue (Top 5 Repo-Specific Hypotheses)

Scored 1–10 on **Impact (I)**, **Confidence (C)**, and **Ease (E)** (`ICE = I x C x E`), each targeting `>= 20%` relative activation lift:

| Rank | Hypothesis | Target Metric | Expected Relative Lift | I | C | E | ICE |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **Hero install path switcher (Standalone React vs. Headless `./core`):** Many visitors arriving from AI-agent / Node threads want the 1-line `./core` tarball install without UI peers, while the hero currently exposes only one tarball copy button. Adding a compact toggle above or beside `#hero-copy-install` for `React UI` vs. `Headless ./core` removes decision friction before scroll. | `copy:install-commands / visits` | `+25–40%` | 9 | 8 | 8 | **576** |
| 2 | **Interactive post-format "Copy this exact contract" bar inside the peeking playground:** After a visitor clicks `Format note` or `Test rejection` (`demo:interaction`), surface a contextual 1-click bar at the bottom of the editor sheet linking directly to `#start` or copying the `./core` install command so demo intent converts immediately into install copies. | `copy:install-commands / demo:interaction` | `+30–50%` | 9 | 7 | 8 | **504** |
| 3 | **Publish `@phil8-li/open-note-editor` to npm registry and switch hero/install commands from pinned GitHub codeload tarballs to `npm i @phil8-li/open-note-editor`:** Removing multi-line `codeload.github.com/.../tar.gz/<40-char-sha>` friction directly addresses the #1 perceived trust and ergonomics barrier for React developers. | `(copy:install-commands + copy:clone-commands) / visits` | `+35–60%` | 10 | 8 | 5 | **400** |
| 4 | **Compare-page decision CTA banner mapped to top search intents (BlockNote vs. Tiptap vs. Lexical AI formatting):** Visitors landing directly on `/compare/` from search or AI citations currently scroll past 3 dense tables before seeing a concrete install command; adding a compact headless `./core` copy box right under the "When Open Note Editor fits well" section captures high-intent comparison traffic. | `copy:install-commands` on `/compare/` | `+25–45%` | 8 | 7 | 7 | **392** |
| 5 | **Bilingual Chinese landing toggle / localized ZH anchor card for `ruanyifeng` and Chinese dev channels:** Open Note Editor already ships bilingual EN + 中文 Fast-justify and voice mode in the playground, so offering a dedicated Chinese quick-start entry section for `utm_source=ruanyifeng` / ZH traffic aligns the hero promise with Chinese-speaking developers. | Activation rate for `source:ruanyifeng` & ZH referrers | `+25–40%` | 7 | 7 | 6 | **294** |

---

## 6. Reusable Cross-Project Growth Playbook, Weekly Cycle & Owner Checklist

### Reusable Cross-Project Growth Playbook
1. **Instrument once, cleanly:** Use `< 3 KB` cookieless `track.js` loaded after `load`, honoring DNT/GPC, preserving only the 4 UTM parameters, and emitting consistent event taxonomy (`source:*`, `campaign:*`, `demo:interaction`, `scroll:50/90`, `engaged:30s`, `copy:*`, `click:*`, `download:*`).
2. **Close the demo-to-install gap:** Interactive hero stages generate high `demo:interaction`; convert that peak intent immediately with a zero-friction install/clone CTA adjacent to the proof.
3. **Treat AEO as compounding distribution (Lane B):** Keep `llms.txt`, `llms-full.txt`, `setup.md`, `index.md`, `compare/index.md`, JSON-LD `@graph`, and `favicon.ico` generated from a single source of truth (`entity.json`) and audited in CI.
4. **Ship one bold bet at a time (Lane A):** Prioritize activation leaks with `>= 20%` upside and log every outcome honestly so learnings transfer across all `phil8-li` repos.

### Autonomous Weekly Cycle (7-Step Loop)
1. **Read this log** (`docs/growth-learnings.md`) to review active experiments, proven rules, and Do Not Repeat items.
2. **Pull fresh exports** from GoatCounter, GitHub Traffic/Insights, and Search Console. **Stop and report if GoatCounter is not yet connected or exports are missing** — never fabricate data.
3. **Score Prediction Accuracy & update verdicts** in the Experiment Ledger once an experiment meets `>= 7` days AND `>= 100` visits (or `>= 30` conversions); otherwise record `EARLY SIGNAL`.
4. **Diagnose the #1 funnel leak** (channel volume vs. `demo:interaction` vs. `engaged:30s` vs. activation rate).
5. **Re-rank the top 3 ICE hypotheses** targeting that specific leak with `>= 20%` relative lift potential.
6. **Execute the #1 hypothesis as a single-hypothesis draft PR** passing all tests, site checks, AEO audits, and `scripts/track-smoke.mjs`.
7. **Output a numbers-first weekly brief** (visits, intent rates, activation rate, deltas, verdict changes, and the new draft PR link).

### Manual Owner Setup Checklist
- [ ] **Enable GoatCounter:** Create a GoatCounter site for `open-note-editor` (or shared portfolio site), set `export const GOATCOUNTER_SITE_CODE = "<your-site-code>"` in `site/track.js`, and verify **"ignore query strings" is turned OFF** in GoatCounter Settings so UTM parameters are preserved in page paths. *(Privacy note: while `GOATCOUNTER_SITE_CODE` is `""`, `site/track.js` performs zero network requests and zero storage access. Before enabling, review GoatCounter's public `count.js` defaults — it sends `location.search`, `document.referrer`, `window.screen.width`, and reads `localStorage.skipgc` — and never place sensitive data in landing-page URL query strings.)*
- [ ] **Upload GitHub Social Preview:** In GitHub repository `Settings -> General -> Social preview`, upload `site/assets/og.jpg` (`1200x630`).
- [ ] **Connect Google Search Console:** Verify ownership of `https://phil8-li.github.io/open-note-editor/` (add the `google-site-verification` meta tag in `site/index.html` if using HTML-tag verification) and submit `https://phil8-li.github.io/open-note-editor/sitemap.xml`.
