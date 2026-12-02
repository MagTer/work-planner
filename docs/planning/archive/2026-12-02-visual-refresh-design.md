---
key: VISUAL-REFRESH
status: closed
purpose: Redesign the Work Planner interface into a calm, modern, exception-first workspace across the operational timeline, annual wheel and side drawers, then ship v0.2.0 to the lab PoC.
touches: [work-planner, home-server]
signed: 2026-12-01
open_decisions: []
constraints:
  work-planner: [ADR-001, ADR-002, ADR-003, ADR-004]
  home-server: [ADR-003, ADR-007, ADR-008, ADR-010, ADR-012, ADR-013, ADR-014, ADR-015, ADR-016, ADR-017, ADR-018, ADR-019, ADR-020, ADR-021, ADR-022, ADR-023, ADR-024, ADR-025, ADR-026, ADR-027, ADR-028, ADR-029, ADR-030, ADR-031, ADR-032, ADR-033, ADR-034, ADR-035, ADR-036, ADR-037, ADR-038, ADR-039, ADR-040, ADR-041, ADR-042, ADR-043, ADR-044, agent-config:ADR-011, agent-config:ADR-014, agent-config:ADR-015]
units:
  U1: [work-planner, todo]
  U2: [work-planner, todo]
  U3: [work-planner, todo]
  U4: [work-planner, chat]
  U5: [home-server, chat]
units_after:
  U2: [U1]
  U3: [U2]
  U4: [U3]
  U5: [U4]
units_merged: []
units_done: [U1, U2, U3, U4, U5]
---

# VISUAL-REFRESH-DESIGN — Calm, exception-first UI redesign (`v0.2.0`)

**Status:** **CLOSED 2026-12-02** — all units (`U1`..`U5`) built, merged, released (`ghcr.io/magter/work-planner:v0.2.0@sha256:46ac8e2e418e510c706448780580fa1cd4926f7df6aa016ce70a70bc9d2830b8`), deployed (`MagTer/home-server` `328ac94`), and verified live on `lab` at `https://workplanner.ternstrom.net` (`/api/meta` reporting `v0.2.0`, `/health` returning `200`). Durable UI decisions promoted to `work-planner:ADR-005` and `AGENTS.md`.
- Originally **SIGNED 2026-12-01** by the operator (*"Alla A"* on `D1`..`D3`).

*Constraints read 2026-12-01 against every in-force ADR in `work-planner` (`work-planner:ADR-001`..`work-planner:ADR-004`) and `home-server` (`home-server:ADR-003`..`home-server:ADR-044`, `agent-config:ADR-011`, `agent-config:ADR-014`, `agent-config:ADR-015`):*
- `work-planner:ADR-001`: deployment remains exclusively on the `lab` cluster (`talos-lab-01` at `workplanner.ternstrom.net`); `clusters/prod/` and `terraform/prod/` stay untouched.
- `work-planner:ADR-002`: zero real personal data in git; URL filters and drawer selections continue keying on stable values (`team` name, calendar `code`, ISO `date`) so visitor sandbox forking never breaks open state; no photo avatars or external assets.
- `work-planner:ADR-003`: the client never compares capacity against floors itself. Neutral shading reflects pure absence share (`0..1`), while warning/error colours (`amber` / `red`) come strictly from engine `findings`. The image remains a single hardened `node:22-alpine` (`1001:1001`) container with zero outbound network calls.
- `work-planner:ADR-004`: weekly deploy rotation and Deploy Lead coverage continue displaying and judging every weekly slot (`no_deploy` and `freeze` included), while capacity floor and event-collision highlights stay bound to shipping slots via engine findings.
- `home-server:ADR-019`, `home-server:ADR-041`, `home-server:ADR-044`: `U5` is a standalone own-app image bump commit in `MagTer/home-server` pinning `ghcr.io/magter/work-planner:v0.2.0@sha256:<digest>` in `clusters/base/work-planner/app.yaml` with trailer `Plan: work-planner/docs/planning/VISUAL-REFRESH-DESIGN.md`.

---

## 1. Findings — why `v0.1.0` reads as cluttered and heavy

Measured against the live `v0.1.0` build (`src/client/`) after closing `work-planner:WORK-PLANNER`:

- **F1 — Inverted heat scale turns healthy 100 % availability into a dark concrete wall.**
  `shareStyle(share)` in `src/client/timeline/styles.ts` computes `rgba(100, 116, 139, 0.08 + share * 0.42)`, and `heatFill(share)` in `src/client/annual/wheelGeometry.ts` computes `rgba(71, 85, 105, 0.12 + share * 0.48)` (implementing `work-planner:WORK-PLANNER-K5`). At `share = 1.0` (everyone working normally), every cell is painted in 50–60 % dark slate, giving uneventful weeks maximum visual weight while vacation squeezes fade paler.
- **F2 — All 11 roles render unconditionally, consuming ~300 px with 500+ repeated numbers.**
  `sortedRoles` in `src/client/timeline/Timeline.tsx` renders a full daily row for every distinct role in the workspace (11 roles in `work-planner:WORK-PLANNER-F1`), plus `Deploy lead team` and `Lead team developers` = 13 rows. Only 3 roles (`Developer`, `Infra`, `Support`) carry `roleCapacityRules` floors; the remaining 8 roles (`PO`, `Manager`, `BA`, `Other`, `UX`, `A/B-test`, `Analysis`, `GA Tracking`) repeat constant counts (`1, 1, 1…`) across all 42 columns in `6w` zoom, weekends included.
- **F3 — ~750 px of vertical chrome and upper bands push `People / absences` off-screen.**
  `header` (~52 px) + 3-row `Toolbar` (~125 px, keeping 7 `Paint absences` buttons permanently visible during read-only browsing) + 4-row sticky date header (~92 px) + `Operations` (~110 px) + standalone `Collision warnings` band (~50 px) + 13-row `Availability` band (~300 px) consume ~730–770 px before HR or People rows start.
- **F4 — Visual noise from triple holiday badges, chopped single-day absence blocks, flat 54-person list, and competing rainbow fills.**
  1. Public holidays render simultaneously in the sticky `Holidays, every country` row, the `Operations` holiday lane, and as rose `SE`/`DE` boxes on every affected person row (54 rows on Swedish red days).
  2. Multi-day absences in `Timeline.tsx` are drawn cell-by-cell with `border-r` hairlines chopping a 5-day vacation into five separate rectangles.
  3. `orderPeople` sorts by team, and `teams` stores a per-team `color`, yet `Timeline.tsx` renders 54 people as an ungrouped flat wall with `Role · Country · Teams` crammed inline and `team.color` unused.
  4. High-saturation fills across six streams (`rose`, `fuchsia`, `orange`, `indigo`, `teal`, `lime`) plus four tinted ring backgrounds in `AnnualWheelSvg.tsx` compete directly with `red`/`amber` collision signals.

---

## 2. Requirements — Hybrid visual design (`v0.2.0`)

- **R1 — Hybrid card-framed workspace & compact single-row chrome.**
  1. Soft neutral canvas (`#f4f6f9` / `slate-100/70`) framing the timeline and annual views inside clean `rounded-xl` white surface cards with subtle borders and shadow.
  2. Streamlined top header: brand mark + `Work Planner` title on the left, centered pill-segmented mode switcher (`Operational timeline` / `Annual wheel (Årshjul)`), and quiet right-hand controls (`Import / Export`, `Admin`, workspace/sandbox badge, subtle version display).
  3. Single-row `Toolbar`: date navigation (`‹`, `Jump to today`, `›`), date range, segmented zoom (`2w | 6w | Quarter`), compact filter pills (`Team`, `Role`, `Country`, `More` popover for `Manager`, `Collisions only` switch), summary `Warnings (N)` pill button, and a single `Paint absences` button that opens a floating/inline brush popover (`Esc` or clicking `Paint absences` closes it).

- **R2 — Quiet, floor-first Capacity & Deploy Lead band (strictly honouring `work-planner:ADR-003`).**
  1. Show `Deploy lead team` (clean week-spanning pills with team colour dot), `Lead team developers`, and roles governed by `roleCapacityRules` (`Developer`, `Infra`, `Support`) — plus any role currently selected in the role filter or implicated by an active `role_floor_breach` finding — by default.
  2. Group remaining non-floor roles behind an inline `+ Show N other roles` / `Hide other roles` toggle row.
  3. **Quiet-when-healthy cells:** 100 % availability (`confirmed === total`) renders on a pure white background with muted `tabular-nums` (`text-slate-400`). Partial absence (`confirmed < total`) applies a whisper-soft cool-slate wash proportional to `1 - confirmed / total` (pure share math, zero floor heuristic). Weekend cells in capacity rows stay blank unless a deploy slot or finding lands on that date.
  4. **Exception pills:** Amber and red pill highlights (`bg-amber-50/amber-100 text-amber-900 ring-amber-400`, `bg-red-50/red-100 text-red-800 ring-red-400`) appear exclusively where `/api/findings` reports a finding.

- **R3 — Unified header warning indicators & collapsible timeline bands.**
  1. Fold the standalone `Collision warnings` band into date-aligned severity dots/pills inside the sticky calendar header (clicking a date's indicator opens `FindingsPanel` filtered to that date, while the toolbar `Warnings (N)` pill opens all findings in range).
  2. Replace heavy uppercase `bg-slate-100` `BandTitle` bars with clean, clickable collapsible section headers (`Operations`, `Capacity & Deploy Lead`, `HR & Reminders`, `Team & Absences`).

- **R4 — Team-grouped People & Absences with initials badges, continuous absence bars, and calm holiday wash.**
  1. Group `shownPeople` under collapsible team subheaders (`▾ Platform · 4`, `▾ Guide & Find · 3`, …, plus `Cross-team` for people with no team), each carrying a `3px` left accent stripe and dot in `team.color`.
  2. Render each person's sticky left cell with a deterministic pastel initials badge (`ON`, `KE`, …), crisp name, and right-aligned `Role · Country` pill (keeping split-team and manager details in `title` tooltip).
  3. Coalesce consecutive daily absences of the same `AbsenceStatus` for a person into smooth **continuous rounded horizontal bars** (`Vacation`, diagonally striped `Preliminary`, half-height `Half day`, `Parental leave`, `Other leave`) laid over an interactive per-day pointer-capture grid so drag-to-paint and per-day `title` attributes (`"<Name>, <Date>: <Status>"`) continue working identically.
  4. Replace the 54× repeated rose `SE`/`DE` boxes on person rows with a subtle warm vertical wash across operations-calendar public holidays and a quiet corner/hatch indicator on person-days with non-operations local holidays (retaining full holiday names in cell tooltips and the `Operations` holiday lane).

- **R5 — Cohesive Annual Wheel (*Årshjul*), Swimlane & Drawer polish.**
  1. Harmonize `AnnualWheelSvg.tsx`, `SwimlaneView.tsx`, `RemindersBanner.tsx`, and `wheelGeometry.ts` with the hybrid palette: neutral white/slate concentric ring backgrounds, softened stream fills with crisp stroke/left-border accents, inverted `heatFill` (`1 - confirmedShare`, near-white when everyone is available, deeper cool slate during heavy absence weeks, engine severity dots on top), and subtler resting `R → D` arcs that emphasize on hover/focus.
  2. Upgrade `PanelFrame` and all right-hand drawers (`DeployPanel`, `FindingsPanel`, `PeriodPanel`, `BootstrapPanel`, `HolidayPanel`, `ImportPanel`, `AdminPanel`) with clean spacing, section cards, and consistent form/button tokens, plus `i18n` coverage (`src/client/i18n/en.ts` + `i18n.test.ts`).

---

## 3. Decisions (all taken 2026-12-01)

- **D1 — Scope of the Hybrid visual refresh (TAKEN 2026-12-01, Option A — *"Alla A"*).**
  Apply the Hybrid design across **both** `Operational timeline` and `Annual wheel (Årshjul)` / `SwimlaneView` plus side drawers (`R1`..`R5`), then release `v0.2.0` to `lab`. *(Rejected Option B: redesigning only `Operational timeline` while leaving `AnnualWheelSvg` and `SwimlaneView` in the `v0.1.0` style.)*

- **D2 — Default role visibility & heat-scale direction in Capacity (TAKEN 2026-12-01, Option A — *"Alla A"*, honouring `work-planner:ADR-003`).**
  Collapse non-floor roles behind `+ Show N other roles` (showing `Deploy lead team`, `Lead team developers`, and `roleCapacityRules` roles — plus any filtered or breached role — by default), omit weekend capacity numbers unless a deploy/finding sits there, and invert neutral shading to `1 - confirmed / total` (pure white at 100 % availability; amber/red strictly from engine findings). *(Rejected Option B: keeping all 11 roles expanded by default.)*

- **D3 — Typography (TAKEN 2026-12-01, Option A — *"Alla A"*).**
  Bundle `@fontsource-variable/inter` locally in the client build (self-hosted WOFF2 inside the container image — zero external CDN requests, strict CSP preserved) with `tabular-nums` on all calendar/capacity numerals. *(Rejected Option B: system sans-serif stack only.)*

---

## 4. Implementation Units & Milestones

- **M1 — Hybrid UI implementation & E2E verification in `work-planner` (`U1`..`U3`).**
- **M2 — Container release `v0.2.0` & live rollout on `workplanner.ternstrom.net` (`U4`..`U5`).**

| Unit | Where / Mode | Depends on | Deliverable & acceptance criteria |
|---|---|---|---|
| **U1** | `work-planner` (`todo`) | — | **Design tokens, typography, app shell, single-row toolbars, paint popover & drawer polish (`R1`, `R5.2`, `D3`).** Bundle `@fontsource-variable/inter` locally in `src/client/index.css` (`tabular-nums` utility), add softened stream/deploy/severity tokens and inverted `shareStyle` (`1 - share`, white at `1.0`) in `src/client/timeline/styles.ts`, redesign `App.tsx` header & `#f4f6f9` canvas, compact `SandboxBanner`, single-row `Toolbar.tsx` with `Warnings (N)` badge, `More` filter popover and `Paint absences` brush popover (`Esc` closes), matching `AnnualToolbar.tsx`, and refreshed `PanelFrame` / side drawers. Unit tests green. |
| **U2** | `work-planner` (`todo`) | `U1` | **Hybrid Operational Timeline: quiet floor-first capacity, collapsible bands, team groups & continuous absence bars (`R2`, `R3`, `R4`, `D2`).** Wrap `Timeline.tsx` in a `rounded-xl` card; fold collision indicators into the sticky date header; implement collapsible bands, floor-first role rows with `+ Show N other roles`, blank quiet weekends, team-grouped people rows (`3px` `team.color` stripe, deterministic initials badges, `Role · Country` tags), coalesced rounded multi-day absence bars over per-day paint cells, and calm holiday column wash. Unit tests in `timeline.test.ts` & `i18n.test.ts` covering absence-run coalescing, team grouping, and role visibility rules. |
| **U3** | `work-planner` (`todo`) | `U2` | **Annual Wheel & Swimlane visual alignment + full Playwright E2E verification (`R5.1`, `D1`).** Refresh `AnnualWheelSvg.tsx`, `SwimlaneView.tsx`, `RemindersBanner.tsx`, and `wheelGeometry.ts` (`heatFill` inverted to absence share, neutral ring backgrounds, refined stream palette & resting `R → D` arcs, card framing); update and extend `annual.test.ts` and `e2e/work-planner.spec.ts` to verify the complete hybrid flow (`Årshjul` → header/toolbar warnings → `+ Show 8 other roles` toggle → `Paint absences` popover drag-paint & sandbox fork/reset → `.xlsx` import/export) with zero console/page errors. |
| **U4** | `work-planner` (`chat`) | `U3` | **Cut and verify `v0.2.0` release (`release` skill).** Bump `package.json` to `0.2.0` via PR, verify `npm run typecheck`, `npm test` (with `REQUIRE_DB_TESTS=1`), `npm run build`, `npm run test:e2e` and `docker build`, tag `v0.2.0` on `origin/main`, watch `release.yml` to completion, and record `ghcr.io/magter/work-planner:v0.2.0@sha256:<digest>`. |
| **U5** | `home-server` (`chat`) | `U4` | **Deploy `v0.2.0` on `talos-lab-01` (`work-planner:ADR-001`, `home-server:ADR-041`).** Commit own-app image bump in `MagTer/home-server` (`clusters/base/work-planner/app.yaml` pinned to `ghcr.io/magter/work-planner:v0.2.0@sha256:<digest>`, trailer `Plan: work-planner/docs/planning/VISUAL-REFRESH-DESIGN.md`, `clusters/prod/` untouched), push, verify Flux reconciliation on `lab`, and confirm `https://workplanner.ternstrom.net/api/meta` (`v0.2.0`) and `/health` (`200`). |

---

## 5. Closure & Release Evidence (2026-12-02)

- **U1..U3 merged on `MagTer/work-planner`:** PR #13 (`4e307d2`), PR #14 (`5b69f58`), PR #15 (`9aed28e`), and manifest bump PR #16 (`e95f85e`).
- **U4 (`v0.2.0` release):** Annotated tag `v0.2.0` pushed on `origin/main`; `.github/workflows/release.yml` run `46822139941` passed `verify` + `build-push` and published `ghcr.io/magter/work-planner:v0.2.0@sha256:46ac8e2e418e510c706448780580fa1cd4926f7df6aa016ce70a70bc9d2830b8`.
- **U5 (`lab` rollout):** `MagTer/home-server` commit `328ac94` pinned `ghcr.io/magter/work-planner:v0.2.0@sha256:46ac8e2e418e510c706448780580fa1cd4926f7df6aa016ce70a70bc9d2830b8` in `clusters/base/work-planner/app.yaml` (`clusters/prod/` untouched per `work-planner:ADR-001`). Flux reconciled on `talos-lab-01`; `GET https://workplanner.ternstrom.net/api/meta` returned `{"name":"work-planner","version":"0.2.0"}` and `GET https://workplanner.ternstrom.net/health` returned `200 {"status":"ok","db":"ok"}`.
