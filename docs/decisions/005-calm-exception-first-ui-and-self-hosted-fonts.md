---
status: accepted
date: 2026-12-01
scope: [work-planner]
rule: Keep capacity shading quiet when healthy (pure white at 100 % availability, neutral cool-slate tint proportional to absence share, and amber/red strictly from engine findings), default capacity rows to floor-governed, filtered or breached roles behind an expandable toggle, and self-host UI fonts inside the container image with zero external CDN requests.
source: "work-planner/docs/planning/archive/2026-12-02-visual-refresh-design.md work-planner:VISUAL-REFRESH-D1..D3"
---
# ADR 005: Calm exception-first UI, floor-first capacity rows, and self-hosted typography

## Status

**Accepted** 2026-12-01 by the operator in `work-planner:VISUAL-REFRESH-D1..D3`; recorded as an ADR
on plan closure 2026-12-02 after `v0.2.0` rolled out live on `lab`.

## Decision

Across both the operational timeline (`Timeline`, `Toolbar`) and the annual planning views
(`AnnualWheelSvg`, `SwimlaneView`, `AnnualToolbar`, `RemindersBanner`, side drawers):

1. **Quiet-when-healthy neutral shading (`work-planner:VISUAL-REFRESH-D1`, `work-planner:VISUAL-REFRESH-D2`):**
   `100 %` availability (`confirmed === total`) renders on a pure white background (`#ffffff`).
   Partial absence applies a muted cool-slate wash proportional to `1 - confirmed / total` with
   zero client-side floor comparison (`work-planner:ADR-003`). Amber and red fills, rings, and dots
   appear exclusively where `/api/findings` reports a warning or error.
2. **Floor-first role visibility (`work-planner:VISUAL-REFRESH-D2`):**
   `Capacity & Deploy Lead` shows `Deploy lead team`, `Lead team developers`, and roles governed by
   `roleCapacityRules` — plus any role currently selected in the role filter or implicated by an
   active `role_floor_breach` finding — by default, collapsing remaining non-floor roles behind an
   explicit `+ Show N other roles` toggle and leaving quiet weekend capacity cells blank unless a
   deploy slot or finding lands on that date.
3. **Self-hosted variable typography (`work-planner:VISUAL-REFRESH-D3`):**
   UI typography uses `@fontsource-variable/inter` bundled locally into `dist/client/assets/*.woff2`
   (`build.assetsInlineLimit: 0` in `vite.config.ts`) with `tabular-nums` on calendar and capacity
   numerals, preserving `font-src 'self'` and zero outbound network requests (`work-planner:ADR-003`).

## Why

Painting `100 %` availability in dark slate and rendering every constant non-floor role across all
columns turned healthy weeks into visual noise and pushed team absences off-screen (`work-planner:VISUAL-REFRESH-F1..F4`).
Inverting neutral shading to absence share and defaulting to floor-governed roles makes exceptions
stand out immediately without moving any capacity judgement into the client.

## Consequences

- Any future capacity view or heatmap in `src/client/` must render full availability neutrally/white
  and reserve `amber` / `red` strictly for engine `findings`.
- Web fonts and static UI assets must be emitted as files served from `'self'` rather than fetched
  from third-party CDNs or inlined as oversized `data:` URIs.
