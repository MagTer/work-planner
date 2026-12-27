# work-planner — Agent Instructions

TypeScript + PostgreSQL web application replacing `Team Planning.xlsx` (macro annual wheel + micro
operational timeline, deploy rotation & lead planning, deterministic collision/capacity engine,
multi-country holiday calendars, and `.xlsx` import/export).

## Start here

- **Live:** `https://workplanner.ternstrom.net` on `home-server`'s production cluster (`prod`)
  since 2026-12-16, a lab-only PoC before that (`work-planner:ADR-001`, amended). The running
  version is the image digest in `home-server`'s `clusters/base/work-planner/app.yaml`.
- **Decisions & archived plans:** Binding rules live in `docs/decisions/` (`work-planner:ADR-001`..
  `work-planner:ADR-006`). Closed designs, measurements and open inferences live in
  `docs/planning/archive/2026-12-01-work-planner-design.md` (closed 2026-12-01) and
  `docs/planning/archive/2026-12-02-visual-refresh-design.md` (closed 2026-12-02).
- **Worktrees (`agent-config:ADR-014`):** `~/dev/work-planner` follows `origin/main` and takes no
  commits. Every change happens in `~/worktrees/work-planner-<name>`.
- **Pull-request gate:** `main` is protected by `pr-gate` (`"review_path": "pr"`). Open a pull
  request for every change; both `test` and `review` checks must pass before merge.
- **Dependabot npm security updates merge themselves (`work-planner:ADR-006`):** the `disarm` and
  `automerge` jobs in `.github/workflows/ci.yml`, run by `src/ci/automergeJob.test.ts`.
  `.agent-config.json`'s `automerge_hold` is what waits for a person; read the ADR's measurement
  before changing it.
- **No real PII in git (`work-planner:ADR-002`):** This repository is public. Never commit real
  employee or manager names, emails, or real `.xlsx` uploads as test fixtures; generate synthetic
  fixtures only.
  - The importer's fixture is generated in code (`src/server/xlsx/__fixtures__/teamPlanning.ts`),
    and the real workbook never enters the tree. A check against the real file runs from outside
    the repository and prints counts only. The method: copy the upload into a fresh directory
    under `/tmp`, import it through the built server with the anonymizer on, scan the preview,
    the sandbox workspace and the *unzipped* export for every name part from the workbook, and
    delete the copy afterwards. Split names on spaces *and* hyphens, and match in any case with a
    glued possessive allowed (`Bos`, `Exempel:s`, `Lars'`): a whole-word scan cannot see the leak
    the anonymizer once had there. The 2026-11-30 leak-scan results are recorded in §7 of the
    archived plan. The anonymizer never hands out a synthetic name that shares a part with a name
    in the upload, so a real name part found in anonymized output is a real leak — except in team
    names (kept untouched per `work-planner:ADR-002`) and all-caps matches of three letters or
    fewer, which the anonymizer reads as acronyms ("BO" next to the name "Bo"). Scan the unzipped
    export, not the ZIP bytes.
- **Judgements in code (`work-planner:ADR-003`, `work-planner:ADR-004`):** Capacity, availability,
  rotation and collision warnings are computed deterministically in shared TypeScript
  (`src/shared/engine`) with unit tests, never guessed. Weekly deploy rotation and Deploy Lead
  coverage include `no_deploy` and `freeze` weeks (`work-planner:ADR-004`). Open non-binding
  inferences and design choices from the initial build are documented in §6–§10 of the archived
  plan (`docs/planning/archive/2026-12-01-work-planner-design.md`), and source comments link there.
- **Client & concurrency invariants:**
  - Every user-facing string goes through `t()` from `src/client/i18n/` and a key in `en.ts`;
    finding codes become words only in `src/client/i18n/findings.ts` and import warning codes in
    `src/client/i18n/importWarnings.ts`. Format calendar years as strings (`String(year)`) so
    `Intl.NumberFormat` never inserts a thousands separator.
  - The client never compares capacity against a floor itself — colour for "too low" comes only
    from a finding (`work-planner:ADR-003`). Neutral shading is quiet when healthy (`100 %`
    availability renders pure white; partial absence tints cool slate proportional to `1 - share`),
    capacity rows default to `roleCapacityRules` / filtered / breached roles behind `+ Show N other roles`,
    and `@fontsource-variable/inter` is bundled locally (`assetsInlineLimit: 0`) with zero external
    CDN calls (`work-planner:ADR-005`).
  - URL filters and drawer selections key on stable values (`team` name, calendar `code`), never
    database row ids: a visitor's first write forks a sandbox that renumbers every row id
    (`work-planner:ADR-002`).
  - Client mutations serialize through `useWrite()` (refetching `workspace` before invalidating
    dependent queries after a sandbox-forking write).
  - Server-side concurrent write locks in PostgreSQL: workspace-capped creates,
    `PUT /api/role-rules`, and `PATCH /api/people/:id` role or team-list changes lock `workspaces`
    (`FOR NO KEY UPDATE`); `POST /api/absences/paint` locks `workspaces` (`FOR NO KEY UPDATE`)
    then the target `people` row (`FOR UPDATE`); `POST /api/deploy-slots/rotation/apply` locks
    `workspaces` (`FOR NO KEY UPDATE`) then `deploy_slots` (`ORDER BY id FOR UPDATE`), as does
    `POST /api/planning-items/bootstrap/apply`; and `.xlsx` import commit locks `workspaces`
    (`FOR UPDATE`). A transaction that locks `workspaces` and child rows locks `workspaces`
    first (single-row edits such as `PATCH /api/deploy-slots/:id` lock no workspace at all), and
    locks `deploy_slots` in `ORDER BY id` order, to avoid deadlocks.
- **Verification:** `npm ci --ignore-scripts`, `npm run typecheck`, `npm test`, `npm run build`,
  `npm run test:e2e`, and `docker build -t work-planner:ci .` (what `.github/workflows/ci.yml`
  runs).
  - **Trap:** without `TEST_DATABASE_URL` the Postgres integration suite is *skipped* and
    `npm test` still passes. Run it locally against a throwaway database whose name ends in
    `_test`, with `REQUIRE_DB_TESTS=1` so a missing URL fails instead of skipping:
    `docker run -d --rm --name wp-test-pg -e POSTGRES_USER=work_planner -e POSTGRES_PASSWORD=work_planner -e POSTGRES_DB=work_planner_test -p 127.0.0.1:55432:5432 postgres:16.14-alpine`,
    then
    `TEST_DATABASE_URL=postgres://work_planner:work_planner@127.0.0.1:55432/work_planner_test REQUIRE_DB_TESTS=1 npm test`.
- **Cluster deployment (`home-server`):** Kubernetes manifests, Longhorn storage, SOPS secrets and
  the `workplanner.ternstrom.net` route live in `MagTer/home-server`, on production since
  2026-12-16 (`clusters/prod/apps/work-planner/`, `terraform/prod/`; `work-planner:ADR-001`,
  amended for `home-server:LONGHORN-PROD-D7`, carried out by `home-server:LONGHORN-PROD-U10`).
  Historical
  `work-planner:WORK-PLANNER-U8` commits in `MagTer/home-server` (`3edd9e9`, `5073243`, `6c50957`)
  carry the pre-archive trailer `Plan: work-planner/docs/planning/WORK-PLANNER-DESIGN.md`, which
  now lives at `docs/planning/archive/2026-12-01-work-planner-design.md`.
