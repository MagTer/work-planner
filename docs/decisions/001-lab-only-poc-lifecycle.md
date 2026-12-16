---
status: amended
date: 2026-11-30
scope: [work-planner]
rule: work-planner runs on home-server's production cluster (prod) at workplanner.ternstrom.net, public on ternstrom.net, its Postgres on Longhorn and backed up with production; the lab is not its home. Moving it again needs a signed plan.
source: "work-planner/docs/planning/archive/2026-12-01-work-planner-design.md work-planner:WORK-PLANNER-D1, work-planner:WORK-PLANNER-D6; amended by home-server/docs/planning/LONGHORN-PROD-DESIGN.md home-server:LONGHORN-PROD-D7"
---
# ADR 001: Full-product showcase, on production since 2026-12-16 (a lab PoC before)

*The file keeps its original name, `001-lab-only-poc-lifecycle.md`, so links to it hold; until
2026-12-16 this title read "Full-product showcase running exclusively as a lab PoC".*

## Status

**Accepted** 2026-11-30 by the operator in `work-planner:WORK-PLANNER-D1` and
`work-planner:WORK-PLANNER-D6`; recorded as an ADR on plan closure 2026-12-01. **Amended**
2026-12-16, below.

**Amended 2026-12-16: promoted to production.** The operator decided on 2026-12-14 that
work-planner moves to production (`home-server:LONGHORN-PROD-D7`, "work-planner flyttar till
prod", in home-server's signed plan `LONGHORN-PROD-DESIGN.md`), so the lab can be switched off
except for rehearsals (`home-server:ADR-019`, amended 2026-12-14). That plan is the "future
signed plan" this decision asked for, and it was read against home-server's in-force ADRs. The
move is `home-server:LONGHORN-PROD-U10`, done 2026-12-16: production's own SOPS Secret,
`clusters/prod/secrets/work-planner.enc.yaml`, encrypted to production's key and to
home-server's platform recipients, which are ops' key and the offline recovery key, and not to
the lab's (`home-server:ADR-018`); the Postgres claim on Longhorn's `longhorn` class instead of
a static partition, the lab's data copied by a verified `pg_dump` and checked table by table, and the route
`workplanner.ternstrom.net` declared and applied in `terraform/prod/routes.auto.tfvars.json`
instead of `terraform/lab`; production answered on it the same day. The full-product scope, the
public policy and every other decision here and in
`work-planner:ADR-002`..`work-planner:ADR-005` are unchanged. Until this date the decision kept
work-planner "exclusively on the home-server lab cluster" (its rule): the sections below are
rewritten for production, and the decision as accepted, its rule and its Decision, Why and
Consequences sections word for word, is kept at the end under "As accepted 2026-11-30", where
the "future signed plan" quoted above stands; the Status text above is the accepted one with
this amendment added after it.

## Decision

`work-planner` is built to full-product quality (*"demo, men inte mvp"*), not a stripped-down
prototype, and is deployed at `https://workplanner.ternstrom.net` via `MagTer/home-server`:
until 2026-12-16 exclusively on the lab (`talos-lab-01`), since then on production (`prod`,
`clusters/prod/apps/work-planner/`, amendment above).

- *Until 2026-12-16:* production (`clusters/prod/`, `terraform/prod/`) received no
  `work-planner` workloads, storage, secrets, or routes. *Since:* production holds all four,
  and the lab's copy is removed once production holds the data (`home-server:ADR-019`).
- Public routing uses the production Cloudflare tunnel (`terraform/prod`, `public_allowed =
  true`, the root that owns the zone-wide `ternstrom_ratelimit` ruleset in
  `terraform/prod/edge.tf`) and `gateway-infra/public` with strict security headers and HSTS
  without `includeSubDomains` (`home-server:ADR-010`, `home-server:ADR-021`,
  `home-server:ADR-022`). Until 2026-12-16 it used the `lab` tunnel the same way.

## Why

The operator scoped the deployment as a public PoC that stays isolated from production
workloads, paging, and backups while still demonstrating the complete product on a public URL.
That isolation ended with the amendment: the lab goes off except for rehearsals, and
home-server's plan names that the site would go down with it unless it moved first
(`home-server:LONGHORN-PROD-D7`, whose decision is the operator's "work-planner flyttar till
prod", 2026-12-14). It now shares production's paging and nightly backups.

## Consequences

- `work-planner` image updates bump the pinned digest in `MagTer/home-server`'s
  `clusters/base/work-planner/app.yaml` (`home-server:ADR-041`), which since 2026-12-16 reaches
  production directly, an app's later changes needing no lab pass (`home-server:ADR-019`).
  Until then it targeted `lab` only.
- Promoting `work-planner` to production required a new plan read against all in-force
  `home-server` ADRs (backups, alerting, RAM headroom, production SOPS secret); that plan is
  `home-server:LONGHORN-PROD`, and the requirement is met.

## As accepted 2026-11-30 (superseded by the amendment of 2026-12-16)

The rule as accepted: "Keep work-planner deployed exclusively on the home-server lab cluster
(talos-lab-01 at workplanner.ternstrom.net) as a PoC; do not promote it to prod without a new
signed plan." The sections as accepted, unchanged:

### Decision

`work-planner` is built to full-product quality (*"demo, men inte mvp"*), not a stripped-down
prototype, and is deployed **exclusively on `talos-lab-01` (`lab`)** at
`https://workplanner.ternstrom.net` via `MagTer/home-server`.

- Production (`talos-01`, `clusters/prod/`, `terraform/prod/`) receives no `work-planner`
  workloads, storage, secrets, or routes unless a future signed plan explicitly promotes it.
- Public routing on `lab` uses `public_allowed = true` on the `lab` Cloudflare tunnel
  (`ternstrom.net`), relying on the zone-wide `ternstrom_ratelimit` ruleset owned by
  `terraform/prod/edge.tf` and `gateway-infra/public` with strict security headers and HSTS
  without `includeSubDomains` (`home-server:ADR-010`, `home-server:ADR-021`,
  `home-server:ADR-022`).

### Why

The operator scoped the deployment as a public PoC that stays isolated from production
workloads, paging, and backups while still demonstrating the complete product on a public URL.

### Consequences

- `work-planner` image updates bump the pinned digest in `MagTer/home-server`'s
  `clusters/base/work-planner/app.yaml` (`home-server:ADR-041`), targeting `lab` only.
- Promoting `work-planner` to production requires a new plan read against all in-force
  `home-server` ADRs (backups, alerting, RAM headroom, production SOPS secret).
