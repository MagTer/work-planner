# work-planner — Agent Instructions

TypeScript + PostgreSQL web application replacing `Team Planning.xlsx` (macro annual wheel + micro
operational timeline, deploy rotation & lead planning, deterministic collision/capacity engine,
multi-country holiday calendars, and `.xlsx` import/export).

## Start here

- **Active plan & architecture:** `docs/planning/WORK-PLANNER-DESIGN.md` (`work-planner:WORK-PLANNER-D1`..`work-planner:WORK-PLANNER-D6`, `work-planner:WORK-PLANNER-U1`..`work-planner:WORK-PLANNER-U8`).
- **Worktrees (`agent-config:ADR-014`):** `~/dev/work-planner` follows `origin/main` and takes no commits. Every change happens in `~/worktrees/work-planner-<name>`.
- **Pull-request gate:** `main` is protected by `pr-gate` (`"review_path": "pr"`). Open a pull request for every change; both `test` and `review` checks must pass before merge.
- **No real PII in git (`work-planner:WORK-PLANNER-D2`):** This repository is public. Never commit real employee or manager names, emails, or real `.xlsx` uploads as test fixtures; generate synthetic fixtures only.
  - The importer's fixture is generated in code (`src/server/xlsx/__fixtures__/teamPlanning.ts`), and the real workbook never enters the tree. A check against the real file runs from outside the repository and prints counts only. The method: copy the upload into a fresh directory under `/tmp`, import it through the built server with the anonymizer on, scan the preview, the sandbox workspace and the *unzipped* export for every name part from the workbook, and delete the copy afterwards. Split names on spaces *and* hyphens, and match in any case with a glued possessive allowed (`Bos`, `Exempel:s`, `Lars'`): a whole-word scan cannot see the leak the anonymizer once had there. The results of 2026-11-30 are in §7 of the plan. The anonymizer never hands out a synthetic name that shares a part with a name in the upload, so a real name part found in anonymized output is a real leak — except in team names, kept as written by the operator's decision (J10 in §7 of the plan), and all-caps matches of three letters or fewer, which the anonymizer reads as acronyms ("BO" next to the name "Bo"). Scan the unzipped export, not the ZIP bytes.
- **Judgements in code:** Capacity, availability, rotation and collision warnings are computed deterministically in shared TypeScript (`src/shared/engine`) with unit tests, never guessed. Rule and import interpretations are listed in §6 (engine) and §7 (import/export) of the plan, each marked as decided by the operator or still an inference.
- **User-facing strings (client):** every string goes through `t()` from `src/client/i18n/` and a key in `en.ts`; finding codes become words only in `src/client/i18n/findings.ts`. The client never compares capacity against a floor itself — colour for "too low" comes only from a finding (§8 of the plan, K5).
- **Verification:** `npm ci --ignore-scripts`, `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e`, and `docker build -t work-planner:ci .` (what `.github/workflows/ci.yml` runs).
  - **Trap:** without `TEST_DATABASE_URL` the Postgres integration suite is *skipped* and `npm test` still passes. Run it locally against a throwaway database whose name ends in `_test`, with `REQUIRE_DB_TESTS=1` so a missing URL fails instead of skipping:
    `docker run -d --rm --name wp-test-pg -e POSTGRES_USER=work_planner -e POSTGRES_PASSWORD=work_planner -e POSTGRES_DB=work_planner_test -p 127.0.0.1:55432:5432 postgres:16.14-alpine`, then
    `TEST_DATABASE_URL=postgres://work_planner:work_planner@127.0.0.1:55432/work_planner_test REQUIRE_DB_TESTS=1 npm test`.
- **Cluster deployment (`home-server`):** Kubernetes manifests, Talos storage, SOPS secrets and the `workplanner.ternstrom.net` route live in `MagTer/home-server` (`work-planner:WORK-PLANNER-U8`, commits there carry `Plan: work-planner/docs/planning/WORK-PLANNER-DESIGN.md`).
