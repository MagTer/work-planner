# work-planner — Agent Instructions

TypeScript + PostgreSQL web application replacing `Team Planning.xlsx` (macro annual wheel + micro
operational timeline, deploy rotation & lead planning, deterministic collision/capacity engine,
multi-country holiday calendars, and `.xlsx` import/export).

## Start here

- **Active plan & architecture:** `docs/planning/WORK-PLANNER-DESIGN.md` (`work-planner:WORK-PLANNER-D1`..`work-planner:WORK-PLANNER-D6`, `work-planner:WORK-PLANNER-U1`..`work-planner:WORK-PLANNER-U8`).
- **Worktrees (`agent-config:ADR-014`):** `~/dev/work-planner` follows `origin/main` and takes no commits. Every change happens in `~/worktrees/work-planner-<name>`.
- **Pull-request gate:** `main` is protected by `pr-gate` (`"review_path": "pr"`). Open a pull request for every change; both `test` and `review` checks must pass before merge.
- **No real PII in git (`work-planner:WORK-PLANNER-D2`):** This repository is public. Never commit real employee or manager names, emails, or real `.xlsx` uploads as test fixtures; generate synthetic fixtures only.
- **Judgements in code:** Capacity, availability, rotation and collision warnings are computed deterministically in shared TypeScript (`src/shared`) with unit tests, never guessed.
- **Cluster deployment (`home-server`):** Kubernetes manifests, Talos storage, SOPS secrets and the `workplanner.ternstrom.net` route live in `MagTer/home-server` (`work-planner:WORK-PLANNER-U8`, commits there carry `Plan: work-planner/docs/planning/WORK-PLANNER-DESIGN.md`).
