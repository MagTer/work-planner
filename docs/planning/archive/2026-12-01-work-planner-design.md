---
key: WORK-PLANNER
status: closed
signed: 2026-11-30
purpose: Replace the Team Planning.xlsx annual wheel and operational schedule with a full TypeScript and Postgres web application deployed as a public PoC at workplanner.ternstrom.net on the lab cluster.
touches: [work-planner, home-server]
open_decisions: []
constraints:
  work-planner: []
  home-server: [ADR-003, ADR-007, ADR-008, ADR-010, ADR-012, ADR-013, ADR-014, ADR-015, ADR-016, ADR-017, ADR-018, ADR-019, ADR-020, ADR-021, ADR-022, ADR-023, ADR-024, ADR-025, ADR-026, ADR-027, ADR-028, ADR-029, ADR-030, ADR-031, ADR-032, ADR-033, ADR-034, ADR-035, ADR-036, ADR-037, ADR-038, ADR-039, ADR-040, ADR-041, ADR-042, ADR-043, ADR-044, agent-config:ADR-011, agent-config:ADR-014, agent-config:ADR-015]
units:
  U1: [work-planner, chat]
  U2: [work-planner, todo]
  U3: [work-planner, todo]
  U4: [work-planner, todo]
  U5: [work-planner, todo]
  U6: [work-planner, todo]
  U7: [work-planner, todo]
  U8: [home-server, chat]
units_after:
  U2: [U1]
  U3: [U2]
  U4: [U2]
  U5: [U2, U3, U4]
  U6: [U2, U3]
  U7: [U5, U6]
  U8: [U7]
units_merged: []
units_done: [U1, U2, U3, U4, U5, U6, U7, U8]
---

# WORK-PLANNER-DESIGN — replacing `Team Planning.xlsx` with `workplanner.ternstrom.net` on `lab`

**Status:** **CLOSED 2026-12-01** — all units (`U1`–`U8`) built, merged, deployed and verified live on `lab` at `https://workplanner.ternstrom.net`. Decided rules moved to `docs/decisions/` (`work-planner:ADR-001`..`work-planner:ADR-004`); durable working rules moved to `AGENTS.md`.
- Originally **SIGNED 2026-11-30** by the operator; all decisions (`D1`–`D6`) taken; the build (`U1`–`U8`) authorised.
- 2026-11-30 (round 1): D1, D3, D4 and the repository-data half of D2 answered by the operator
  (*"1, C - demo, men inte mvp / 2, A / 3, Allt / 4, typescript och Postgres /
  workplanner.ternstrom.net"*).
- 2026-11-30 (round 2): D2 Option A (*"1 a"*) and D5 (*"2 ok"*) accepted, and deployment scoped
  exclusively to the `lab` cluster as a PoC (*"3 Undra om den kan gå på labbet och aldrig ta sig
  till prod, eftersom det är en poc"*).
- 2026-11-30 (round 3): D6 Option A (*"A"*) accepted — `workplanner.ternstrom.net` routes publicly
  to `talos-lab-01` (`public_allowed = true` in `terraform/lab/main.tf`), leaving `prod`
  (`talos-01`) completely untouched.
- 2026-11-30 (repository placement): `MagTer/work-planner` created on GitHub, cloned to
  `~/dev/work-planner`, and made the owner of this plan (*"Skapa repo work-planner i min github och
  klona lokalt i dev mappen, lägg planen där"*). Commits in `home-server` for `U8` carry the
  trailer `Plan: work-planner/docs/planning/WORK-PLANNER-DESIGN.md`.

*Constraints read 2026-11-30 against every in-force `home-server` ADR (`home-server:ADR-003`..`home-server:ADR-044`,
`agent-config:ADR-011`, `agent-config:ADR-014`, `agent-config:ADR-015`):*
- `home-server:ADR-010`, `home-server:ADR-021`, `home-server:ADR-022`, `home-server:ADR-023`:
  `workplanner.ternstrom.net` sits on the public apex (`ternstrom.net`), routes exclusively through
  `gateway-infra/public` via `ClusterIP` (`80 -> 8000`), never dual-homes on `falle.se`, and carries
  the operator's explicit go-ahead in `D1` and `D6` before `terraform apply`.
- `home-server:ADR-013`, `home-server:ADR-028`, `home-server:ADR-034`: structured JSON stdout logs
  hold no PII or secrets; `/health` distinguishes `200` (DB reachable) from `503` (DB fault).
- `home-server:ADR-017`, `home-server:ADR-018`: `clusters/lab/secrets/work-planner.enc.yaml` is
  SOPS-encrypted by the operator on `ops` with the `lab` cluster recipient plus platform recipients;
  no secret enters an agent session.
- `home-server:ADR-019`: the workload lands on `lab` first — and by `D1` stops there as a PoC unless
  a later plan promotes it.
- `home-server:ADR-030`, `home-server:ADR-031`: `terraform/lab` runs only from `ops`, preceded by a
  live RAM headroom check on `talos-lab-01` and `pve-02`.
- `home-server:ADR-041`: `work-planner` image in `clusters/base/work-planner/app.yaml` is pinned as
  `ghcr.io/magter/work-planner:<tag>@sha256:<digest>`.
- `home-server:ADR-044`: `work-planner` crosses into `home-server` only via container image/tag pin,
  route, and secret in `U8`, with no cross-repo path or layout seams against `agent-config` or
  `second-brain-ai`.

---

## 1. Findings — what `Team Planning.xlsx` solves and where it breaks

Read directly from the XML and formula AST of `Team Planning.xlsx` on 2026-11-30 (8 visible
worksheets, 10,757 formula cells on `Overview`, 918 formula cells on `Vacations`).

- **F1 — The core domain is cross-stream operational collision detection, not a calendar.**
  The workbook joins eight sheets across ~54 people, ~12 teams (`Platform`, `Guide & Find`,
  `Walter`, `Engage`, `Identity`, `OtD`, `Common`, `DEXI`, `CRM`, `CCM`, `Marketing Automation`,
  `B2B`), 11 roles (`Developer` 17, `PO` 12, `Manager` 6, `BA` 5, `Infra` 4, `Other` 3, `UX` 2,
  `Support` 2, `A/B-test` 1, `Analysis` 1, `GA Tracking` 1) and 7 managers. Its value is putting
  five operational streams onto one timeline so planners see how they collide:
  1. **Weekly Tuesday deploys (`Deploy Schedule`, 122 rows)** with status (`Deploy` / `No Deploy`),
     a 4-deploy rolling **`Deploy Lead Team`** rotation across five teams (`Platform` →
     `Guide & Find` → `Walter` → `Engage` → `Identity`, with `OtD?` noted in `N7`), an intended
     `Deploy Lead` person, and freeze/scope notes (`Bugfix only`, `Vacation pause`, `X-Mas break`,
     `Innovation week`).
  2. **Monthly Wednesday demos (`Demo Schedule`, 25 rows).**
  3. **Impacting events (`Impacting Events`, 74 rows):** external platform releases (`EBP`,
     `CoroPak`), `Roadmap fusion #1..#4`, `Dev Meet #1..#3`, `Innovation week`, `Skills days`,
     `Security days`, `Monitoring days`, `TechX Hackathon`, and decision deadlines (`Deployschema
     for summer` / `Christmas Holidays`).
  4. **Public holidays & school breaks (`Public Holidays`, 49 rows).**
  5. **HR schedule (`HR Schedule`, 19 dated rows + scratch notes)** and **team absences
     (`Vacations`, 54 people × 917 days, `2025-10-23`..`2028-04-26`).**

- **F2 — Hardcoded column ceiling produces 558 `#N/A` errors (`Overview` rows 12–14).**
  Availability for `Infra`, `Support` and `Developers` is computed with
  `(COUNTIF(Vacations!$C:$C, "<Role>") - COUNTIFS(Vacations!$C:$C, "<Role>", INDEX(Vacations!$A:$AAA, 0, MATCH(B$2, Vacations!$A$2:$AAA$2, 0)), "<>")) & " / " & COUNTIF(Vacations!$C:$C, "<Role>")`.
  Column `AAA` is column 703 (`2027-09-21`), whereas `Vacations` spans 921 columns (`AIK`,
  `2028-04-26`) and `Overview` spans 1,179 columns (`ASI`, `2029-01-12`). Every cell after
  `2027-09-21` evaluates to `#N/A` (186 broken days × 3 rows = 558 error cells).

- **F3 — `INDEX/MATCH` silently drops same-day events and forces row-copying for spans.**
  Every event band in `Overview` (`R4`..`R9`, `R18`) uses `INDEX(<Sheet>!$B:$B, MATCH(B$2, <Sheet>!$A:$A, 0))`.
  `MATCH(..., 0)` returns only the **first** row matching a date: a second `Impacting Event` or
  `HR Schedule` item on the same date vanishes from `Overview` with no warning. Multi-day events
  (`Roadmap fusion`, 3–5 days; `Innovation week`, 4 days; `Sport Break`, 5 days) have to be
  duplicated manually as one row per day.

- **F4 — Availability math is blind to uncertainty, half-days, split teams, and the active `Deploy Lead Team`.**
  1. `COUNTIFS(..., "<>")` counts *any* non-empty cell as 100 % absent: tentative markers (`(x)` 8,
     `x?` 6, `(X)` 5, `?` 2), half-days (`1/2 X` 1) and parental leave (`FL` 2) are indistinguishable
     from confirmed vacation (`x` 1,394 / `X` 324).
  2. `Overview` displays only global role totals (`4 / 4` Infra, `2 / 2` Support, `17 / 17`
     Developers). It never computes capacity inside **that week's `Deploy Lead Team`** — so a week
     where 13/17 developers are working globally can still have 0/4 developers available in the
     team responsible for leading the Tuesday deploy.
  3. Two team members carry slash-joined dual teams (`Engage / Guide & Find`, `OtD / Platform`) and
     8 rows (managers / cross-team BAs) carry no team, which flat string matching cannot attribute
     cleanly.

- **F5 — Crucial operational context is invisible in `Overview` or encoded as free-text hacks.**
  `Deploy Schedule` column `E` (`Bugfix only`, `Vacation pause`, `Proposal Summer break`) and
  `Impacting Events` column `C` (`to be confirmed`) are never pulled into `Overview`. `Deploy Lead`
  (`Deploy Schedule` column `D`) is empty across all 122 weeks because assigning a person is
  disconnected from seeing who in the `Deploy Lead Team` is actually working that week. Non-Swedish
  public holidays (`Carnival Monday`, `Corpus Christi`, `Whit Monday`, `Maundy Thursday`, colored
  `#FFB9B9`) are typed directly into individual employees' vacation cells because colleagues work
  across countries without per-country holiday calendars.

- **F6 — The "annual wheel" half (`Target Content`) could not be built in Excel at all.**
  Sheet 8 (`Target Content`, 34 rows) and `HR Schedule!G12` (*"Kanske uppdelat på reminder och
  deadline? Period funkar inte"*) document the missing macro layer: quarterly HR processes (`Q1`
  Jan–Mar performance dialogues, target setting, development plans, salary review; `Q2` succession
  reviews; `Q3` mid-year review; `Q4` feedback, evaluation and potential assessment), monthly/weekly
  ceremonies (`QPulse`, `Demo & retro`, `Kompetensfika`, `Department meeting`), rule-based releases
  (`CoroPak` *"First weekday in Mars / October"*), and reminder-before-deadline workflows (`Enter
  summer vacation schedule` in April ahead of `Summer Vacation Planning complete`). Meanwhile, a
  1,178-column daily grid requires a `JUMP TO TODAY` hyperlink formula just to navigate.

- **F7 — Running lab-only on `talos-lab-01` behind `workplanner.ternstrom.net`.**
  1. **Isolation from production (`scripts/lab-guests.sh`, `scripts/k8s-clusters.sh`):** `talos-lab-01`
     (`VMID 220` on `pve-02`, `6144 MB` RAM, `cpu_units = 20`) is observed in the daily brief,
     never pages Telegram on a pod restart, and is exempt from `backup-run.sh` Azure dumps (while
     still carrying `backup.falle.se/dump: postgres` on the base `StatefulSet` so
     `backup-k8s-selftest.sh` passes). Production (`talos-01`) receives zero extra workloads,
     secrets or attack surface.
  2. **Disk headroom on `talos-lab-01`:** `terraform/lab/variables.tf` declares `data_gb = 40` on
     `scsi2` (`sync=standard`), with `32 GiB` currently allocated across `lab_data_volumes` (`2 + 4
     + 1 + 6 + 2 + 6 + 5 + 2 + 4`), leaving **`8 GiB` free** — `"work-planner-pg" = { size = "2GiB" }`
     fits without resizing the disk. Live RAM headroom on `talos-lab-01` and `pve-02` is checked
     before provisioning (`home-server:ADR-031`).
  3. **Public route on `lab` (`public_allowed`):** `terraform/prod/edge.tf` owns the singleton
     Cloudflare `http_ratelimit` ruleset (`ternstrom_ratelimit`, 1,500 req / 10 s per IP) on
     `ternstrom.net`. Because its expression (`http.request.uri.path wildcard "/*"`) applies
     **zone-wide** to every proxied CNAME in `ternstrom.net`, setting `public_allowed = true` on
     `module "tunnel"` in `terraform/lab/main.tf` places `workplanner.ternstrom.net` behind that
     same Cloudflare edge rate limit while routing traffic exclusively to `lab`'s tunnel.

---

## 2. Requirements — full product scope ("demo, men inte mvp")

- **R1 — Dual-scale visualization (Macro Årshjul + Micro Operational Timeline), not an Excel clone.**
  1. **Macro view (Årshjul / Annual & Quarterly Overview):** A visual annual wheel (circular
     ring-by-stream view **and** switchable 12-month swimlane view) showing multi-month/quarter
     periods from `Target Content` (HR cycles, release windows, summer/Christmas deploy freezes,
     recurring ceremonies), major milestones, reminders, and capacity heat bands across the year.
  2. **Micro view (Operational Collision Matrix & Week Planner):** Focused 2-week / 6-week /
     12-week / custom range timeline with one-click *Today* anchor, keyboard navigation, sticky
     Operational + Availability + Team/Person bands, multi-item day cells (never truncating multiple
     same-day events), and instant filtering by Team, Role, Manager, Country, Absence status, or
     *Collisions/Warnings only*.

- **R2 — Deploy schedule, 4-week team rotation & Deploy Lead assignment.**
  Manage weekly (or custom-date) deploy slots with typed status (`deploy`, `no_deploy`,
  `bugfix_only`, `freeze`), visible rationale/notes, a rotation generator for the 5+ participating
  teams (defaulting to 4 deploys per team, editable per slot with shift/ripple support), and inline
  `Deploy Lead` selection that ranks members of the active `Deploy Lead Team` by their actual
  availability during that deploy week.

- **R3 — Structured absences, split-team memberships & country holiday calendars.**
  1. **Typed absence statuses:** `confirmed` (full vacation, `1.0` absence), `preliminary`
     (tentative `?`/`(x)`, tracked separately in capacity), `half_day` (`0.5` absence),
     `parental_leave` (`FL`, `1.0` absence), and `other_leave`, with drag-to-paint / range entry in
     the UI.
  2. **Team & role topology:** People have a primary role, optional manager, country/region code,
     and `0..N` team memberships with explicit weights (e.g. `100 %` single team, or `50 % / 50 %`
     for `Engage / Guide & Find` and `OtD / Platform`).
  3. **Country holiday calendars:** Built-in + editable holiday sets per country/region (`SE`, `DE`,
     `DK`, `NO`, `IN`, etc., plus school breaks as non-red informational bands). Swedish red days
     render in the global Operations band while each employee's assigned country calendar
     automatically marks them unavailable on their local public holidays without manual vacation
     entries.

- **R4 — Deterministic collision & readiness engine (in code).**
  Computed server-side and tested as pure domain logic (honouring the principle behind
  `home-server:ADR-026` — judgements are deterministic code, never guessed):
  1. **`deploy_team_low_capacity`:** Active `Deploy Lead Team` developer or total availability on a
     scheduled `deploy` / `bugfix_only` day falls below configurable threshold (showing both
     *confirmed available* and *if preliminary absences happen*, e.g. `2.0–3.0 / 5.0`).
  2. **`role_floor_breach`:** Global role availability (`Infra`, `Support`, `Developer`, or any
     configured critical role) drops below its minimum floor on a workday or deploy day.
  3. **`deploy_lead_missing_or_absent`:** A `deploy` within the upcoming planning horizon (default
     28 days) has no `Deploy Lead` assigned, or its assigned `Deploy Lead` has an absence or local
     public holiday on the deploy date or day after.
  4. **`deploy_event_collision`:** A `deploy` lands on a Swedish public holiday, an active freeze
     period, or overlaps a high-impact event (`EBP` / `CoroPak` release, `Innovation week`,
     `Roadmap fusion`).
  5. **`upcoming_reminder_or_deadline`:** Surfaces active HR/operational reminders (`reminder_date`
     reached, `deadline_date` pending) as actionable banners linked to the affected stream (e.g.
     *Summer Vacation Planning* linking straight to summer weeks with unconfirmed absences).

- **R5 — First-class periods, reminders vs deadlines & recurring rules (`Target Content`).**
  Events and process items support single dates, multi-day spans (`start_date`..`end_date`),
  quarter/month process bands (`process_area`: `HR`, `WEB`, `EXTERNAL`, `HOLIDAY`), explicit
  `reminder_date` + `deadline_date` pairs, `is_tentative` (`to be confirmed`), `owner_role`, and
  annual recurrence templates (e.g. *"First weekday in March / October"*, *"4-week team rotation"*)
  to bootstrap a new planning year in seconds.

- **R6 — Lossless `Team Planning.xlsx` importer (with PII anonymizer) & exporter.**
  1. **Import:** Accepts `Team Planning.xlsx` (and future workbooks following its 8-sheet layout),
     parses people, split teams, roles, managers, all 917+ vacation columns (mapping `X`, `x`,
     `(x)`, `(X)`, `x?`, `?`, `1/2 X`, `FL`, and inline foreign holiday labels into typed records),
     `Deploy Schedule`, `Demo Schedule`, `Impacting Events` (collapsing consecutive identical
     daily rows into single multi-day spans), `Public Holidays`, `HR Schedule`, and `Target Content`,
     returning a dry-run preview report before commit.
  2. **Deterministic PII anonymizer:** Option (forced **on** in public unauthenticated/sandbox mode,
     selectable by admin) that deterministically maps person and manager names to realistic
     synthetic names while preserving 100 % of teams, roles, holiday countries, absence shapes,
     deploy rotations and collisions.
  3. **Export:** Exports the current workspace back to a clean `.xlsx` workbook or JSON snapshot.

- **R7 — Rich synthetic seed dataset in git (zero real PII).**
  The repository ships with a realistic ~54-person synthetic organization across 12 teams (including
  split-team UX/developers, 5 rotating deploy teams, multi-country staff in SE/DE/DK/NO/IN,
  `Q1`–`Q4` annual wheel processes, summer/Christmas squeezes, and planted collision cases exercising
  every `R4` rule) so `workplanner.ternstrom.net` demonstrates the full product immediately upon
  opening.

- **R8 — Hardened public HTTP & upload surface.**
  Strict JSON/multipart body limits (max `5 MiB` upload), ZIP entry count and uncompressed byte
  caps (anti-zip-bomb), pure data XML parsing (never evaluating formulas or macros), parameterized
  queries via ORM, strict CSP / HSTS (without `includeSubDomains`) / `X-Content-Type-Options` /
  `X-Frame-Options` headers on the `HTTPRoute`, per-IP write/import rate limiting inside the app in
  addition to Cloudflare's edge, and zero outbound internet egress (`CiliumNetworkPolicy`).

- **R9 — Full `home-server` cluster compliance (on `lab`).**
  Non-root UID/GID `1001`, `readOnlyRootFilesystem: true`, `capabilities.drop: ["ALL"]`,
  `seccompProfile: RuntimeDefault`, `/health` readiness (`200` when DB query succeeds, `503` when
  Postgres is down; TCP liveness so a DB restart does not crash-loop the app), structured JSON logs
  to stdout without PII or secrets (`home-server:ADR-013`, `home-server:ADR-028`,
  `home-server:ADR-034`), Postgres 16 on `scsi2` (`sync=standard`), SOPS-encrypted lab secret
  (`home-server:ADR-017`, `home-server:ADR-018`), `CERT_HOSTS` + `k8s-probe.sh lab` coverage, and
  `dns/ternstrom.net.zone` export kept in sync (`cloudflare-dns-drift`).

---

## 3. Decisions (all taken 2026-11-30)

- **D1 — Product bar and PoC lifecycle (TAKEN 2026-11-30).**
  `work-planner` is built as a **full-featured product showcase** (*"demo, men inte mvp"*), not a
  stripped-down prototype, and runs **exclusively on the `lab` cluster (`talos-lab-01`)** as a PoC
  (*"Undra om den kan gå på labbet och aldrig ta sig till prod, eftersom det är en poc"*). Production
  (`talos-01`) is never touched unless a later plan explicitly promotes it.

- **D2 — Personal data, repository visibility & visitor sandbox isolation (TAKEN 2026-11-30).**
  - **Zero real personal data in git** (*"2, A"*): `MagTer/work-planner` is a **public** GitHub
    repository under the standard `repo-baseline` ruleset. Synthetic seed data drives tests, CI and
    the default canonical workspace.
  - **Visitor sandboxes + passcode admin (*"1 a"*):**
    1. Every visitor sees the canonical synthetic demo immediately with zero login wall.
    2. Any visitor edit or `.xlsx` upload transparently forks an **ephemeral sandbox workspace** in
       Postgres bound to an `HttpOnly; Secure; SameSite=Lax` cookie (`ttl = 24h`, capped at `50`
       active sandboxes with LRU/TTL pruning). Visitor `.xlsx` imports **force the PII name
       anonymizer on**, so real employee names never land in Postgres.
    3. Mutating or resetting the canonical workspace (or toggling off the anonymizer) requires an
       admin session unlocked with `WORKPLANNER_ADMIN_PASSWORD` (SOPS-encrypted in
       `clusters/lab/secrets/work-planner.enc.yaml`).

- **D3 — Initial release scope (TAKEN 2026-11-30).**
  All capabilities (`R1`–`R9`) ship in the initial release (*"3, Allt"*): macro annual wheel + micro
  operational timeline, deploy rotation & lead planning, smart collision/capacity warnings,
  structured absence types + per-country holiday calendars, periods & reminder/deadline split, and
  `.xlsx` import/export.

- **D4 — Core language and database (TAKEN 2026-11-30).**
  **TypeScript** across backend and frontend, backed by **PostgreSQL 16** (*"4, typescript och
  Postgres"*), living in `MagTer/work-planner` and deployed via `home-server`.

- **D5 — Concrete TypeScript & Postgres stack (TAKEN 2026-11-30, *"2 ok"*).**
  Single repository `MagTer/work-planner` (`src/shared`, `src/server`, `src/client`) producing one
  multi-stage Docker image (`node:22-alpine`, user `1001:1001`, port `8000`):
  - **Shared (`src/shared`):** TypeScript types, Zod schemas, pure capacity/collision engine (`R4`),
    recurrence helpers, and deterministic name anonymizer.
  - **Backend (`src/server`):** **Fastify 5** + **Drizzle ORM** (`postgres.js`) with startup SQL
    migrations guarded by `pg_advisory_lock`, Pino JSON logging, and bounded pure-TS ZIP/XML `.xlsx`
    import/export (`fflate` + `fast-xml-parser`).
  - **Frontend (`src/client`):** **React 19 + TypeScript + Vite + Tailwind CSS v4 + TanStack Query**,
    interactive SVG **Årshjul** + sticky **Operational Timeline** and **Absence Grid**.
  - **Tests & CI:** `vitest` (unit + Postgres integration), `playwright` E2E, SHA-pinned GitHub
    Actions (`repo-baseline`) publishing `ghcr.io/magter/work-planner:<tag>`.

- **D6 — Public `workplanner.ternstrom.net` routed to `lab` (TAKEN 2026-11-30, *"A"*).**
  - Storage and compute on `talos-lab-01`: `"work-planner-pg" = { size = "2GiB" }` carved from the
    existing `8 GiB` free on `scsi2` (`sync=standard`), preceded by a live RAM headroom check on
    `talos-lab-01` and `pve-02` (`home-server:ADR-031`); `postgres:16.14-alpine` (`64Mi` req /
    `256Mi` limit) + `work-planner` (`96Mi` req / `384Mi` limit); zero-world-egress
    `CiliumNetworkPolicy`.
  - Routing (`home-server:ADR-010`, `home-server:ADR-021`, `home-server:ADR-022`): set
    `public_allowed = true` on `module "tunnel"` in `terraform/lab/main.tf` (documenting reliance on
    `terraform/prod/edge.tf`'s zone-wide `ternstrom_ratelimit`), declare `workplanner.ternstrom.net`
    (`auth: "public"`, `service: "http://cilium-gateway-public.gateway-infra.svc.cluster.local:80"`,
    `reason` citing `work-planner:WORK-PLANNER-D1` and `work-planner:WORK-PLANNER-D6`) in
    `terraform/lab/routes.auto.tfvars.json`, bind `HTTPRoute` (methods `GET`, `HEAD`, `POST`, `PUT`,
    `PATCH`, `DELETE`, strict security headers, HSTS without `includeSubDomains`) to
    `gateway-infra/public`, add `workplanner.ternstrom.net` to `CERT_HOSTS` (`ops-status.sh`), and
    refresh `dns/ternstrom.net.zone` via `cloudflare-export.sh export ternstrom.net`.

---

## 4. Architecture & Data Model

### 4.1 Request and network flow (`workplanner.ternstrom.net` → `lab`)

```mermaid
flowchart LR
  User["Browser (Internet)"] --> CF["Cloudflare Edge (ternstrom.net TLS + 1500/10s Zone Rate Limit)"]
  CF --> Tunnel["cloudflared (lab-k8s tunnel on talos-lab-01)"]
  Tunnel --> GW["Cilium Gateway on lab (gateway-infra/public)"]
  GW -->|"8000/TCP (CiliumNP: ingress only)"| App["work-planner Pod (Node 22 + Fastify + React SPA)"]
  App -->|"5432/TCP (CiliumNP: app only, zero world egress)"| PG["work-planner-postgres StatefulSet"]
  PG --> PV["Static local PV /var/mnt/work-planner-pg (talos-lab-01 scsi2 sync=standard)"]
```

### 4.2 Relational schema (`work_planner` database)

| Table | Key columns & invariants | Replaces in Excel |
|---|---|---|
| `workspaces` | `id`, `slug` (`canonical` or random sandbox token), `name`, `is_canonical`, `expires_at`, `created_at` | Single shared workbook file |
| `holiday_calendars` | `id`, `workspace_id`, `code` (`SE`, `DE`, `DK`, `NO`, `IN`, …), `name` | Implicit Swedish-only sheet + inline cell text |
| `holiday_entries` | `id`, `calendar_id`, `start_date`, `end_date`, `name`, `kind` (`public_holiday`, `school_break`, `company_bridge`) | `Public Holidays` + colored empty/text cells in `Vacations` |
| `teams` | `id`, `workspace_id`, `name`, `short_code`, `color`, `participates_in_deploy_rotation`, `rotation_order`, `min_devs_on_deploy` | `Vacations!B`, `Deploy Schedule!C` & `N` |
| `people` | `id`, `workspace_id`, `display_name`, `role`, `manager_name`, `calendar_id`, `active` | `Vacations!A,C,D` |
| `person_teams` | `person_id`, `team_id`, `weight` (`0.5` for `Engage / Guide & Find`, `1.0` default) | Slash-separated strings in `Vacations!B` |
| `absences` | `id`, `person_id`, `start_date`, `end_date`, `status` (`confirmed`, `preliminary`, `half_day`, `parental_leave`, `other_leave`), `note` | 917 day columns in `Vacations` (`X`, `x`, `(x)`, `?`, `1/2 X`, `FL`) |
| `role_capacity_rules` | `id`, `workspace_id`, `role`, `min_available_weekdays`, `min_available_deploy_days` | Hardcoded `Infra`, `Support`, `Developer` rows in `Overview!R12:R14` |
| `deploy_slots` | `id`, `workspace_id`, `deploy_date`, `status` (`deploy`, `no_deploy`, `bugfix_only`, `freeze`), `lead_team_id`, `lead_person_id`, `comment` | `Deploy Schedule!A:E` + `Overview!R6:R8` |
| `planning_items` | `id`, `workspace_id`, `stream` (`demo`, `impacting_event`, `hr`, `ceremony`, `freeze_window`, `release`), `process_area`, `title`, `start_date`, `end_date`, `reminder_date`, `deadline_date`, `is_tentative`, `owner_role`, `recurrence_rule`, `notes` | `Demo Schedule`, `Impacting Events`, `HR Schedule`, `Target Content` |

### 4.3 Capacity & collision calculation (replacing `Overview` formulas)

For each date $d$ and person $p$:
- If $d$ falls in a `public_holiday` / `company_bridge` entry of $p$'s `holiday_calendar`:
  `unavailable_confirmed(p, d) = 1.0` (with reason `holiday:<name>`).
- Else from `absences` overlapping $d$:
  - `confirmed`, `parental_leave`, `other_leave` → `unavailable_confirmed = 1.0`
  - `half_day` → `unavailable_confirmed = 0.5`
  - `preliminary` → `unavailable_preliminary = 1.0`
- Team availability on date $d$ for team $T$:
  $$\text{total}(T) = \sum_{p \in T} w_{p,T}, \quad \text{confirmed\_avail}(T, d) = \sum_{p \in T} w_{p,T}\,(1 - u_{\text{conf}}(p, d)), \quad \text{worst\_case\_avail}(T, d) = \sum_{p \in T} w_{p,T}\,(1 - \max(u_{\text{conf}}(p, d), u_{\text{prelim}}(p, d)))$$

---

## 5. Implementation Units & Milestones

- **M1 — Repository baseline, domain core & lossless Excel bridge (`U1`–`U4`).**
- **M2 — Full web UI (Årshjul + Operational Timeline + Sandbox/Admin safety) & release (`U5`–`U7`).**
- **M3 — Lab cluster storage, public route & live PoC deployment at `workplanner.ternstrom.net` (`U8`).**

| Unit | Where / Mode | Depends on | Deliverable & acceptance criteria |
|---|---|---|---|
| **U1** | `work-planner` (`chat`) | — | **Repository baseline & TypeScript/Fastify/Vite/Drizzle/Vitest scaffold.** Add SHA-pinned PR test workflow, Dependabot (`github-actions`, patch/minor) and `agent-review.yml` (`repo-baseline`: operator sets floor, `CLAUDE_CODE_OAUTH_TOKEN`, and ruleset, then PR adds `"review_path": "pr"`), plus working TypeScript workspace (`src/shared`, `src/server`, `src/client`) with green `npm test` and `tsc --noEmit`. |
| **U2** | `work-planner` (`todo`) | `U1` | **Postgres schema, migrations, synthetic seed & REST API.** Drizzle schema + startup advisory-locked migrations, `/health` (`200` / `503`), workspace sandbox session middleware (`24h` TTL, max 50) + passcode admin auth (`D2`), CRUD endpoints for teams, people, split memberships, calendars, absences, deploy slots and planning items, plus the rich 54-person synthetic seed (`R7`). Integration-tested against real Postgres. |
| **U3** | `work-planner` (`todo`) | `U2` | **Deterministic capacity, rotation & collision engine (`R2`, `R4`, `R5`).** Pure shared TypeScript module + API endpoints computing daily/weekly role availability, `Deploy Lead Team` capacity (confirmed vs preliminary), 4-deploy team rotation generator/shifter, Deploy Lead candidate ranker, reminder/deadline alerts, and all collision rules, with exhaustive unit tests (including every broken case from `F2`–`F5`). |
| **U4** | `work-planner` (`todo`) | `U2` | **`Team Planning.xlsx` importer, deterministic PII anonymizer & `.xlsx` exporter (`R6`).** Bounded ZIP/XML parser handling shared strings, serial dates, multi-day row coalescing, vacation token classification (`X`/`x`/`(x)`/`?`/`1/2 X`/`FL`/foreign holidays), dry-run diff preview, forced-on public / toggleable admin name anonymizer, and `.xlsx`/JSON export. Tested against synthetic workbooks mirroring all 8 sheets of `Team Planning.xlsx`. |
| **U5** | `work-planner` (`todo`) | `U2`, `U3`, `U4` | **Operational Micro View, Absence Grid & Deploy Planner UI (`R1`, `R2`, `R3`).** Sticky multi-stream timeline (`Operations`, `Collision Warnings`, `Active Deploy Team & Role Availability`, `HR`, `People/Absences`), *Jump to Today*, zoom levels (2w / 6w / quarter), drag-to-paint typed absences, multi-country holiday badges, inline `Deploy Lead` picker, and filter bar (team, role, manager, country, collisions only). |
| **U6** | `work-planner` (`todo`) | `U2`, `U3` | **Macro Årshjul View & Period/Ceremony Manager (`R1`, `R5`).** Interactive SVG circular annual wheel + switchable 12-month quarterly swimlane view displaying HR cycles (`Q1`–`Q4`), release windows (`EBP`, `CoroPak`), deploy freeze windows, recurring ceremonies, reminder→deadline arcs, and click-through drill-down into the micro timeline for any segment or month. |
| **U7** | `work-planner` (`todo`) | `U5`, `U6` | **Import/Sandbox UI, container hardening, Playwright E2E & `v0.1.0` release (`R8`, `R9`).** `.xlsx` import wizard with dry-run summary & anonymizer toggle, sandbox banner (*"Sandbox mode — Reset / Admin unlock"*), multi-stage `Dockerfile` (`UID 1001`, read-only rootfs compatible), Playwright E2E suite covering Årshjul → collision drill-down → absence edit → `.xlsx` import, tag `v0.1.0` (`release` skill) and verify digest on `ghcr.io/magter/work-planner`. |
| **U8** | `home-server` (`chat`) | `U7` | **Deploy PoC on `talos-lab-01` at `workplanner.ternstrom.net` (`D1`, `D6`, `home-server:ADR-030`, `home-server:ADR-031`).** Verify live RAM headroom on `talos-lab-01` / `pve-02`; add `work-planner-pg` (`2GiB`, inside the `8 GiB` free on `scsi2`), `public_allowed = true` and `workplanner.ternstrom.net` (`auth: "public"`) in `terraform/lab` (applied from `ops`, followed by `cloudflare-export.sh export ternstrom.net`); add `clusters/base/work-planner/` + `clusters/lab/apps/work-planner/` + operator-encrypted `clusters/lab/secrets/work-planner.enc.yaml` + `CERT_HOSTS` entry (`clusters/prod/` untouched); pass `check-manifest-auth.py`, `cluster-admission-check.sh` and `backup-k8s-selftest.sh`; verify live `https://workplanner.ternstrom.net`, `k8s-probe.sh lab gate` & `path`, sandbox isolation, `.xlsx` import with anonymization, and Postgres restart recovery. Commits carry `Plan: work-planner/docs/planning/WORK-PLANNER-DESIGN.md`. |

---

## 6. `U3` engine — interpretations made while building (2026-11-30)

The plan fixes *which* rules exist (`R2`, `R4`); these choices of *how* each one judges were made
while building `work-planner:WORK-PLANNER-U3` (`src/shared/engine/`). Unless marked as decided, each is
an inference from the source named and stays open to reversal; the code comment at each site
points here.

| # | Choice | Inferred from |
|---|---|---|
| I1 | A breach of a floor by *confirmed* availability is `error`; one reached only if every preliminary absence happens is `warning`. | `R4.1` asks to show both numbers; `F4.1` (preliminary must not read as confirmed). |
| I2 | Role floors are judged on weekdays that are not public holidays or bridge days in the operations calendar (`SE`), and on any day with a shipping deploy. | `R3.3` (Swedish red days form the global Operations band); judging every red day would flag the whole organisation absent. |
| I3 | On a shipping deploy day the role floor is the higher of `min_available_weekdays` and `min_available_deploy_days`. | A deploy day is also a weekday; the schema does not say the deploy floor replaces the weekday one. |
| I4 | Every `impacting_event` and `release` item collides with an overlapping deploy (`warning`); demos, HR items and ceremonies never do. | `R4.4` names EBP/CoroPak, Innovation week and Roadmap fusion; the schema has no per-item impact flag and the workbook calls the whole sheet *Impacting Events*. |
| I5 | A `bugfix_only` slot inside a `freeze_window` is not a collision; a `deploy` slot is (`error`, `warning` if the window is tentative). | The seed's *Summer Deploy Pause (Bugfix Only)* window and `Deploy Schedule!E` (`Bugfix only`). |
| I6 | The Deploy Lead is judged on the deploy day and the next weekday (a Friday deploy is followed up on Monday). | `R4.3` says "deploy date or day after"; a weekend follow-up day would excuse every Friday deploy. |
| I7 | A passed deadline is not reported as overdue. | The model records no completion, so overdue and done cannot be told apart. |
| I8 | Lead candidates are every active member of the lead team, ranked by coverage, then worst-case days available that week; `?roles=` narrows them. | `R2` ranks "members of the active Deploy Lead Team"; the workbook's `Deploy Lead` column is empty, so no role convention could be read. |
| I9 | Applying a rotation clears a slot's lead when that person is not a member of the slot's new lead team. | `R2` couples lead and team; keeping a non-member would plant a `lead_not_in_team` finding. |
| I10 | **Decided by the operator, 2026-11-30:** every weekly slot uses up the rotation turn, shipping to prod or not (*"det går alltid deployer till dev och test så ett ansvar finns även fast det inte är deploy till prod … Ansvaret rullar alltså på som vanligt"*). The seed follows the same rule. | The first version skipped `no_deploy`/`freeze` slots after the synthetic seed. It was wrong: the real `Deploy Schedule` counts every week (measured 2026-11-30, rows 39–42). |
| I11 | **Decided by the operator, 2026-11-30:** the Deploy Lead rule (`deploy_lead_missing_or_absent`) judges every weekly slot, `no_deploy` and `freeze` included, because the lead is responsible for dev/test deploys those weeks too (*"Kör på A för lead rollen"*). Capacity and collision rules still judge shipping slots only. | Raised by the PR #7 review after I10: with every week carrying a lead, an absent lead on a frozen week went unreported. |

Not in `U3`: expanding `recurrence_rule` templates into a new planning year (`R5`). The unit's
deliverable names reminder/deadline alerts only. Recurrence belongs with the period manager in
`U6` unless the operator says otherwise.

---

## 7. `U4` importer and exporter — interpretations and measurements (2026-11-30)

**Measured against the real `Team Planning.xlsx` (local only, never in git), anonymizer on:** 54
people, 12 teams (5 in rotation), 392 absences from 1,751 day cells (1,719 confirmed, 21
preliminary, 1 half day, 2 parental leave, 8 text labels), 112 deploy slots (93 deploy, 18
no_deploy, 1 bugfix_only), 35 holiday entries and 102 planning items. Exporting that import and
importing the export gave the same counts. No real name, and no part of one, occurs in the
anonymized preview, the sandbox workspace or the unzipped export. A first measurement found one
synthetic name equal to a real person's full name, and several synthetic first or last names
equal to real ones. The anonymizer now skips any synthetic name that shares a part with a name
in the upload; after that change, the count was zero. Synthetic names are assigned by order of
appearance, never derived from the real name.

Two workbook defects found on the way:
- `Vacations!AO2` holds `48` where 2025-11-28 belongs. Two people's cells for that day were
  silently dropped until the importer learned to restore a non-date between two dates exactly two
  days apart (warning `date_cell_inferred`).
- `Deploy Schedule` has 6 dated rows (114–119) without a status. They are skipped and reported
  (`unknown_deploy_status`), never guessed. The `122 rows` in §1 came from the sheet's declared
  dimension `A1:P123`; 118 rows actually carry a date.

Unless marked as decided, the choices below are inferences, each open to reversal.

| # | Choice | Inferred from |
|---|---|---|
| J1 | The workbook has no country column, so everyone is placed on the `SE` calendar. Foreign holiday names typed into vacation cells (`Carnival Monday`, `Whit Monday` …) are imported as `other_leave` with the name as note, so availability equals what the workbook showed. | Assigning a country from labels was rejected: `Whit Monday` is a holiday in DE, DK and NO alike. |
| J2 | Absence and event day-runs join across weekends; holiday runs do not. | Vacations are marked on weekdays; a Mon–Fri week plus the next Monday is one absence. |
| J3 | `Deploy` with comment *Bugfix only* → `bugfix_only`; `No Deploy` → `no_deploy`. Comments such as *X-Mas break* or *Vacation pause* are kept as text, not turned into `freeze`. | The workbook has only the two status values. |
| J4 | Rotation order is the order teams first appear in *Responsible Team*, not the side list in column N (which reads *Gulde & Find* and *OtD?*). | Measured in the real sheet. |
| J5 | Rotating teams get `minDevsOnDeploy = 1`. No role floors are imported (warnings `min_devs_defaulted`, `no_role_floors`). | The workbook holds neither. |
| J6 | Impacting Events: a title with *release* → `release`; *Deployschema* → an `hr` deadline; *(preliminary)* or *to be confirmed* → tentative. | `F1.3`, `F5`. |
| J7 | Target Content months are placed in a target year. By default that is the first 1 January among the Vacations dates (2026 for the real file), and a period that ends in an earlier month wraps into the next year. Rows in categories another sheet holds with real dates (deploy, Impacting Events, Demo Schedule) are skipped, so collisions are not counted twice. Rows without any month are skipped and reported. | Measured: CoroPak and Skills days appeared twice before the skip. |
| J8 | **Decided by the operator, 2026-11-30:** an admin may import without the anonymizer into any workspace, the canonical one included (*"i den här demon spelar riktiga namn ingen roll"*). Visitors stay forced on (`D2`). | The first version refused unanonymized imports into canonical, which was stricter than `D2`. That refusal is withdrawn. |
| J9 | The upload is the raw workbook body (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`), not multipart. | One file per request; no multipart parser dependency. |
| J10 | **Decided by the operator, 2026-11-30:** team names pass the anonymizer untouched (*"team namn kan få vara intakta med, det är inget hemligt"*). | The PR #7 review noted that a team named after a person would leak, and a version on this branch scrubbed team names. That was withdrawn on the operator's word. |
| J11 | **Decided by the operator, 2026-11-30:** visitor imports keep fully synthetic names, as `work-planner:WORK-PLANNER-D2` says (*"Kör på påhittade namn som D2 säger"*). The alternative, keeping real first names with synthetic surnames, was rejected: it would store real first names in Postgres, and in a small organisation a first name plus team and role often identifies a person. |  |

The `.xlsx` export follows the same sheet layout, and what that layout cannot hold is listed
at the top of `src/server/xlsx/export.ts`. The JSON export is lossless.

---

## 8. `U5` operational timeline — interpretations and verification (2026-12-01)

Built in `src/client/` (`App.tsx`, `timeline/`, `panels/`, `i18n/`) plus one endpoint,
`POST /api/absences/paint` (`src/shared/absencePaint.ts` decides the record changes, the server
applies them in one transaction with the person row locked). Capacity and findings come from
`/api/capacity` and `/api/findings`; the person-day cells of the absence grid use the engine's
own `CapacityIndex.personDay`, built in the browser from `/api/workspace`, so the grid shows
exactly what capacity counts.

**The view is a URL contract** for the Årshjul drill-down of `work-planner:WORK-PLANNER-U6`:
`/?from=<ISO date>&zoom=2w|6w|quarter&team=<team name>&role=<role>&manager=<name>&country=<calendar code>&collisions=1`.
`from` is moved to its week's Monday; anything unreadable falls back to today's week and no
filter (`src/client/timeline/view.ts`). Every filter is a value, never a record id: a
visitor's first write forks a sandbox that renumbers every id, and a filter by team id then
matched nobody (found by the PR #8 review, measured 7 people → 0 in the browser).

Unless marked as decided, each choice below is an inference, open to reversal.

| # | Choice | Inferred from |
|---|---|---|
| K1 | *Collisions only* narrows the People band to the people the findings in view name: the lead of a lead finding, the developers of a short-handed lead team who are not fully there that day, and the people of a breached role who are not fully there that day. Other bands are not filtered. | `R1.2` lists it among the people filters; the findings carry no person list, so "not fully there" is read from the engine's person-day. |
| K2 | *Quarter* zoom is 13 weeks from the anchor week, not a calendar quarter. | Every zoom starts on the anchor week's Monday, so navigation stays one rule. |
| K3 | The *active deploy team* of a week is the lead team of that ISO week's earliest deploy slot that has one, shown Monday to Sunday; a later slot in the same week is not drawn in that lane (the first version drew every slot there while the developer row used only the earliest, found by the PR #8 review). | `F4.2` judges capacity inside "that week's Deploy Lead Team". |
| K4 | A paint stroke replaces what it covers, and erase cuts records at the stroke's edges. | The engine lets the largest share of overlapping records win, so stacking a half day on a vacation would change nothing. |
| K5 | Capacity cells are shaded by share available, with no colour for "too low". Red and amber appear only where the engine reported a finding. | `Judgements in code` (`AGENTS.md`): the client does not compare against floors itself. |
| K6 | The interface is English (`src/client/i18n/en.ts`, dates as `en-GB`). | The workbook and the earlier scaffold are English. A Swedish catalogue is a second file with the same keys. |
| K7 | While one write is in flight the interface refuses another, rather than queueing it. | A visitor's first write forks a sandbox that renumbers every id; a queued write built from the old snapshot would name ids the sandbox does not have. |

**Not built in `U5`:** editing people, teams, holiday calendars and planning items in the
interface (the API has them; `R3.3` editable holiday sets and the period manager are `U6`), notes
on painted absences, and the sandbox banner with reset and admin unlock (`U7`).

**Verified 2026-12-01:** unit tests for the paint planner, view state, lane packing, people
filters and every finding text; a Postgres integration test of the paint endpoint, whose
concurrency check failed 3 of 3 runs with the row lock removed. In headless Chromium, through
the built server on a fresh seeded database, with no console errors: all five bands at every
zoom; a drag-painted vacation (7–9 Dec) forked a sandbox and an erase click on 8 Dec split it;
the top lead candidate was assigned; a rotation was previewed and applied; arrow keys,
Shift+arrow, `T` and `1`–`3` moved the view and the URL; *Collisions only* narrowed 54 people
to 5. **Not verified:** painting by touch (pointer capture is set, never run on a touch device),
and screen-reader use.

---

## 9. `U6` annual wheel, recurrence bootstrap & holiday manager — interpretations and verification (2026-12-01)

Built in `src/shared/engine/recurrence.ts`, `src/server/routes/api.ts`
(`POST /api/planning-items/bootstrap/preview` and `POST /api/planning-items/bootstrap/apply`),
and `src/client/annual/` (`AnnualWheelSvg.tsx`, `SwimlaneView.tsx`, `AnnualToolbar.tsx`,
`RemindersBanner.tsx`, `PeriodPanel.tsx`, `BootstrapPanel.tsx`, `HolidayPanel.tsx`,
`annualView.ts`, `wheelGeometry.ts`), wired into `src/client/App.tsx` behind a header mode
switcher alongside the `U5` operational timeline.

The URL contract now recognises `/?view=annual&year=<YYYY>&layout=wheel|swimlane&area=<processArea>&stream=<stream>`.
Omitting `view` keeps the `U5` operational timeline URL unchanged. Clicking a quarter, month,
week heat wedge, or active reminder navigates directly into the `U5` timeline via its URL
contract (`/?from=<ISO>&zoom=2w|6w|quarter`). Clicking a planning period in the wheel or
swimlane opens `PeriodPanel` for editing; its *Open in operational timeline* button drills
down to that period's start week. Browser Back/Forward returns cleanly between annual and
timeline views with state and filters preserved.

Unless marked as decided, each choice below is an inference, open to reversal.

| # | Choice | Inferred from |
|---|---|---|
| L1 | Inside-out from the hub, the circular wheel draws four planning rings (`ceremonies`: `demo`, `ceremony`; `freezes`: `freeze_window`; `releases`: `release`, `impacting_event`; `hr`: `hr`), an operations-calendar holiday band (`public_holiday`, `company_bridge`, `school_break`) between `ceremonies` and `freezes`, a 52/53-week capacity heat ring, and outer month (`Jan`–`Dec`) and quarter (`Q1`–`Q4`) navigation rings. Overlapping spans in the same planning ring automatically sub-lane. | Keeps all six `PlanningStream` values and operations holidays legible on one 12-month circle without overlapping arcs. |
| L2 | Annual capacity heat shades each week wedge by neutral capacity share (`capacity?granularity=week`) with no client-side floor colouring; red and amber markers come strictly from `/api/findings` (`K5`). | `Judgements in code` (`AGENTS.md`): the client never evaluates capacity floors itself. |
| L3 | `recurrence_rule` expansion supports `ANNUAL:Q1..Q4`, `ANNUAL:<MON>[-<MON>]`, `FIRST_WEEKDAY:<MM>`, `MONTHLY:(FIRST|SECOND|THIRD|FOURTH|LAST)_(MON..SUN)`, `BIWEEKLY:<DOW>`, and `WEEKLY:<DOW>`, preserving reminder/deadline offsets from the source item and shifting embedded 4-digit year tokens in titles by the year delta (so `2026–2027` becomes `2028–2029`). Unrecognized rules are skipped and reported to the user rather than guessed. | Covers the recurring rules used in the seed data and standard annual/monthly/biweekly/weekly cadences while failing visibly on freeform strings. |
| L4 | Bootstrapping a year creates a Tuesday deploy slot only for ISO weeks that have no existing deploy slot on any weekday (so a week whose deploy was moved to Wednesday never gets a second slot). If a generated Tuesday falls on a closed day in the operations calendar (`public_holiday` or `company_bridge`), the slot is created as `no_deploy` with the holiday name(s) in `comment` rather than `deploy`, while still receiving a lead team and consuming a rotation turn (`I10`). Rotation starts from the trailing run of the latest rotating-team slot strictly before the target year's first Tuesday ISO week; within the target year, every existing slot consumes a turn (`I10`), and if an existing slot assigns a rotating team different from the running cursor (e.g. a manual shift or an imported partial year without prior-year history), the cursor re-anchors on that team as turn 1 of a fresh run (users can adjust any mid-turn anchor with the `U5` rotation editor). Repeating bootstrap for the same year is idempotent; `POST /api/planning-items/bootstrap/apply` caps a single request at 500 planning items and 60 deploy slots (inserted in chunks of 100) and locks both the workspace row (`FOR NO KEY UPDATE`) and the workspace's `deploy_slots` rows (`ORDER BY id FOR UPDATE`, matching `rotation/apply`, which was also given `ORDER BY id` so both routes lock in the same deterministic order) so concurrent bootstrap and rotation writes serialize cleanly. | Prevents duplicate weekly slots, avoids scheduling production deploys on operations holidays, and prevents duplicate writes on double-clicks or parallel tabs. |
| L5 | Editable country holiday calendars (`R3.3`) live in a drawer accessible from the Annual wheel toolbar (`Holidays`), supporting `public_holiday`, `company_bridge`, and `school_break` entries and identifying the selected calendar by `code` (never by row `id`) so a visitor's first write that forks a sandbox preserves selection across renumbered ids. | Same sandbox-fork invariant discovered in `U5` (PR #8 review). |
| L6 | Calendar years passed into `t(...)` are formatted as strings (`String(year)`) so `Intl.NumberFormat` never inserts a thousands separator (`2,026`). | Caught during the headless Chromium check of the wheel SVG `aria-label`. |

**Verified 2026-12-01:** unit tests for recurrence rule parsing, year bootstrap planning,
week-level deduplication, operations-holiday `no_deploy` handling, multi-year title shifting,
deploy-slot rotation continuation and idempotency (`src/shared/engine/recurrence.test.ts`),
annual route parsing/drill-down, wheel geometry, lane packing and week heat aggregation
(`src/client/annual/annual.test.ts`), and i18n year/month/percent helpers
(`src/client/i18n/i18n.test.ts`); Postgres integration test of preview, sandbox-forking apply,
idempotency, canonical isolation and concurrent apply serialization
(`src/server/api.integration.test.ts`); full typecheck, build, and headless Chromium run
through the built server on a fresh seeded database with zero console errors (wheel 2026,
Q3 drill-down + Back, swimlane 2026, July drill-down + Back, create period with sandbox fork
and delete, bootstrap 2028 preview + apply, and adding a holiday entry in `DE`).
**Not verified:** screen-reader traversal of the SVG wheel, touch interaction on narrow
viewports, and printing the SVG wheel.

---

## 10. `U7` import/sandbox UI, container hardening, Playwright E2E & `v0.1.0` release (2026-12-01)

Built across the client (`src/client/panels/SandboxBanner.tsx`, `AdminPanel.tsx`,
`ImportPanel.tsx`, `src/client/i18n/importWarnings.ts`, `src/client/api.ts`,
`src/client/App.tsx`), server (`src/server/app.ts`), container & release pipeline
(`Dockerfile`, `.dockerignore`, `.github/workflows/release.yml`, `.github/workflows/ci.yml`),
and Playwright E2E suite (`playwright.config.ts`, `e2e/work-planner.spec.ts`).

Design choices recorded here (open to reversal unless noted):

- **Baseline security headers in Fastify (`R8`):** `buildApp()` attaches `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and a strict `Content-Security-Policy` (allowing `style-src 'self' 'unsafe-inline'` for inline SVG/React positioning styles, with `script-src 'self'` and `frame-ancestors 'none'`) via an `onSend` hook as defense-in-depth alongside the `HTTPRoute` headers in `U8`.
- **Dynamic package version (`release` skill):** `/api/meta` reads `package.json` at startup (`0.1.0`) instead of hardcoding a fallback string, and `.github/workflows/release.yml` refuses to publish a tag whose `vX.Y.Z` name does not match `package.json`.
- **Import dry-run invariant:** Any change to the selected `.xlsx` file, anonymizer toggle, or target year clears the dry-run preview so a commit always matches what was previewed. Non-admin visitors have the anonymizer checkbox locked on; locking admin snaps it back on immediately. Binary import commits share the serialized `useWrite()` lock (`K7`) and refetch `workspace` before invalidating dependent queries so renumbered sandbox ids cannot trigger transient 404s.
- **Multi-stage container (`R9`):** `Dockerfile` uses `node:22-alpine` (`builder`, `prod-deps`, `runtime`), copies only production `node_modules`, `dist/`, `package.json`, and `drizzle/`, and runs as numeric `USER 1001:1001` with zero runtime disk writes (`readOnlyRootFilesystem: true` verified).
- **GHCR release (`D5`, `home-server:ADR-041`):** `.github/workflows/release.yml` builds `linux/amd64` with `provenance: false` on `v*` tags and pushes `ghcr.io/magter/work-planner:v<version>` and `:sha-<short>`.

**Verified 2026-12-01:** `npm run typecheck`, `REQUIRE_DB_TESTS=1 npm test` (14 test files / 171 tests against Postgres 16.14, including `describeImportWarning` for every `ImportWarningCode`, dynamic `/api/meta` version, and security headers), `npm run build`, Playwright E2E suite (`e2e/work-planner.spec.ts`: 3/3 passed — Årshjul → December 2026 collision drill-down → drag-painted absence edit → sandbox banner & reset; `.xlsx` dry-run preview with forced visitor anonymization, commit, zero-leak verification & `.xlsx`/`.json` export; admin wrong-password rejection, unlock, unanonymized preview toggle & re-lock), and hardened Docker run (`--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges:true`, `--user 1001:1001`) answering `200` on `/health`, `/api/meta` (`0.1.0`), `/`, and `/api/export.xlsx` with JSON stdout logs.

---

## 11. `U8` lab cluster deployment & live verification (2026-12-01)

Deployed as a lab-only PoC on `talos-lab-01` (`D1`, `D6`) through three commits on
`MagTer/home-server` `main` (each authored before archival and therefore carrying the
pre-archive trailer `Plan: work-planner/docs/planning/WORK-PLANNER-DESIGN.md`, which points
to this archived file):

- `3edd9e9`: `clusters/base/work-planner/` (`postgres.yaml`, `app.yaml` pinning
  `ghcr.io/magter/work-planner:v0.1.0@sha256:8198498a688346450750efe616f9ad07e0f1d76eaa5964d97159974ecf5d3d66`,
  `networkpolicy.yaml`, `httproute.yaml`, `kustomization.yaml`), `clusters/lab/` namespace,
  gateway patch, local PV (`2Gi`), Flux decrypting Kustomization and operator-encrypted
  `secrets/work-planner.enc.yaml` (3 lab recipients), `terraform/lab/` (`work-planner-pg = 2GiB`,
  `public_allowed = true`, `workplanner.ternstrom.net` with `auth: "public"`), `AGENTS.md`, and
  `docs/architecture.md`. `clusters/prod/` and `terraform/prod/` untouched.
- `5073243`: added `work-planner-secrets` to `clusters/lab/apps.yaml` `spec.dependsOn` so Flux
  decrypts the secret before reconciling workloads.
- `6c50957`: refreshed `dns/ternstrom.net.zone` with the proxied CNAME for
  `workplanner.ternstrom.net` targeting the `lab` Cloudflare tunnel.

**Deviation from §3 (`D6`) / §2 (`R9`) — `CERT_HOSTS`:** `CERT_HOSTS` in `home-server`'s
`scripts/ops-status.sh` was retired 2026-10-02 with Dokploy (Cloudflare manages edge TLS and
`scripts/k8s-probe.sh lab gate` reads `routes.auto.tfvars.json` automatically), so no
`CERT_HOSTS` edit was required.

**Verified live 2026-12-01 on `ops` and `talos-lab-01`:**

- **RAM headroom (`home-server:ADR-031`):** `2.69 GiB` / `6 GiB` working set on `talos-lab-01`
  via `TELEMETRY_CLUSTER=lab telemetry-query` before provisioning.
- **Terraform & storage (`home-server:ADR-030`):** `terraform apply` in `terraform/lab` from `ops`
  (`1 added, 2 changed, 0 destroyed`); Talos `u-work-planner-pg` (`2.1 GB`, `xfs`) mounted at
  `/var/mnt/work-planner-pg`.
- **Cluster state & guards:** `work-planner` (`1/1 Running`, `RESTARTS: 0`, migration
  `0000_initial.sql`) and `work-planner-postgres-0` (`1/1 Running`); all Flux Kustomizations
  `Ready=True`; `scripts/cluster-admission-check.sh lab` 39 passed / 0 failed;
  `scripts/k8s-probe.sh lab` `gate` ok (21 declared routes), `path` ok (`200`), `flux` ok (10 Ready);
  `scripts/cloudflare-export.sh check ternstrom.net` 0 drift.
- **Public HTTP & security headers:** `https://workplanner.ternstrom.net` answered `HTTP/2 200`
  with `strict-transport-security: max-age=31536000` (no `includeSubDomains`), strict CSP,
  `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and
  `Permissions-Policy`; `/health` answered `200 {"status":"ok","db":"ok"}`; `/api/meta` answered
  `{"name":"work-planner","version":"0.1.0"}`.
- **Sandbox isolation & `.xlsx` anonymization:** `POST /api/absences` forked a `wp_sandbox`
  cookie (`HttpOnly; Secure; SameSite=Lax`) isolated from canonical (31 vs 30 absences), then
  cleaned via `POST /api/sandbox/reset`. Visitor `POST /api/import/xlsx?dryRun=true&anonymize=false`
  was refused `403 anonymizer_required`; `POST /api/import/xlsx?mode=commit` forked a sandbox,
  anonymized person names (0 leaked marker names), left canonical untouched, and cleaned via
  `POST /api/sandbox/reset`.
- **Postgres restart recovery:** `kubectl delete pod work-planner-postgres-0` moved `/health` to
  `503 {"status":"degraded","db":"error"}` while `work-planner` stayed `RESTARTS: 0`; 14 s later
  Postgres returned `1/1 Running`, `/health` returned `200`, and canonical data (54 people, 30
  absences, 78 deploy slots) remained intact.

**Left open / non-blocking at close:**

- Engine inferences `I1`–`I9` (§6), import inferences `J1`–`J7` & `J9` (§7), anonymizer acronym
  exemption (all-caps ≤ 3 letters, §7), timeline inferences `K1`–`K7` (§8), and annual-wheel
  inferences `L1`–`L6` (§9) remain open to reversal if future feedback asks to change them.
- Screen-reader traversal of the SVG wheel, touch painting on narrow/touch devices, and printing
  the SVG wheel were not verified.
- Dev-only Dependabot alert on `esbuild` (Vite dev server) was not triaged during the initial build.
