---
status: accepted
date: 2026-11-30
scope: [work-planner]
rule: Advance the Deploy Lead Team rotation and enforce the Deploy Lead assignment and availability check on every weekly deploy slot, including no_deploy and freeze weeks; judge capacity floors and event collisions on shipping slots only.
source: "work-planner/docs/planning/archive/2026-12-01-work-planner-design.md §6"
---
# ADR 004: Weekly deploy rotation and Deploy Lead coverage include non-shipping weeks

## Status

**Accepted** 2026-11-30 by the operator during `work-planner:WORK-PLANNER-U3` (`I10` and `I11`
in §6 of `work-planner:WORK-PLANNER`); recorded as an ADR on plan closure 2026-12-01.

## Decision

1. **Every weekly slot consumes a rotation turn:** The 4-week `Deploy Lead Team` rotation
   advances on every weekly deploy slot, including `no_deploy` and `freeze` weeks (matching
   the real `Deploy Schedule` workbook and the synthetic seed).
2. **Deploy Lead coverage applies to every weekly slot:** The `deploy_lead_missing_or_absent`
   check judges every weekly slot within the planning horizon, including `no_deploy` and
   `freeze` weeks.
3. **Capacity floors and event collisions remain shipping-only:** `deploy_team_low_capacity`,
   deploy-day `role_floor_breach`, and `deploy_event_collision` still judge shipping slots
   (`deploy`, `bugfix_only`) only.

## Why

As the operator explained on 2026-11-30, deployments to `dev` and `test` still happen during
production freeze and `no_deploy` weeks, so team and Deploy Lead responsibility continues to
roll every week even when nothing ships to production.

## Consequences

- Both the rotation planner (`src/shared/engine/rotation.ts`) and year bootstrap
  (`src/shared/engine/recurrence.ts`) assign a rotating lead team and consume a turn on
  holiday `no_deploy` weeks as well as normal weeks.
- Missing or absent leads during freeze or `no_deploy` weeks surface as findings so backup
  leads can be assigned for `dev`/`test` deploys.
