---
status: accepted
date: 2026-11-30
scope: [work-planner]
rule: Keep MagTer/work-planner public with zero real personal data in git; isolate every unauthenticated visitor write or xlsx upload in a 24h sandbox with forced synthetic person-name anonymization (keeping team names intact), while allowing an unlocked admin to write canonical or import unanonymized workbooks.
source: "work-planner/docs/planning/archive/2026-12-01-work-planner-design.md work-planner:WORK-PLANNER-D2"
---
# ADR 002: Zero real PII in git, visitor sandbox isolation, and forced visitor anonymization

## Status

**Accepted** 2026-11-30 by the operator in `work-planner:WORK-PLANNER-D2` and the `.xlsx`
anonymizer decisions in §7 of `work-planner:WORK-PLANNER` (`J8`, `J10`, `J11`); recorded as an
ADR on plan closure 2026-12-01.

## Decision

1. **Zero real PII in git:** `MagTer/work-planner` is a public GitHub repository. Real
   employee/manager names, email addresses, and real `Team Planning.xlsx` uploads never enter
   git history, fixtures, tests, or PR descriptions. Deterministic synthetic data drives tests,
   CI, and the canonical demo workspace.
2. **Transparent visitor sandboxes:** Unauthenticated visitors load the canonical demo
   immediately with no login wall. Any visitor write or `.xlsx` upload forks an ephemeral
   sandbox workspace in PostgreSQL bound to an `HttpOnly; Secure; SameSite=Lax` cookie
   (`ttl = 24h`, capped at 50 active sandboxes with LRU/TTL pruning).
3. **Forced visitor anonymization (synthetic names, intact teams):** Unauthenticated `.xlsx`
   previews and imports force the deterministic PII name anonymizer **on** (refusing
   `anonymize=false` with `403 anonymizer_required`). Person and manager names are replaced
   with fully synthetic names that never share a name part with any name in the upload (the
   alternative of keeping real first names was rejected). Team names pass through untouched.
4. **Passcode admin unlock:** Mutating or resetting the canonical workspace, or importing an
   `.xlsx` workbook with the anonymizer disabled (into either a sandbox or canonical), requires
   an unlocked admin session backed by `WORKPLANNER_ADMIN_PASSWORD` (SOPS-encrypted in
   `MagTer/home-server`).

## Why

A public showcase needs zero friction for visitors while preventing shared-state vandalism and
keeping real employee personal data out of both the public repository and unauthenticated
sandbox rows in Postgres.

## Consequences

- Any UI filter or drawer selection must key on stable values (team name, calendar code),
  never database row ids, because a visitor's first write forks a sandbox that renumbers ids.
- Local verification against the real workbook runs strictly outside the repository (under a
  temporary directory deleted afterwards) and reports counts only.
