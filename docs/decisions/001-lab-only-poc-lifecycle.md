---
status: accepted
date: 2026-11-30
scope: [work-planner]
rule: Keep work-planner deployed exclusively on the home-server lab cluster (talos-lab-01 at workplanner.ternstrom.net) as a PoC; do not promote it to prod without a new signed plan.
source: "work-planner/docs/planning/archive/2026-12-01-work-planner-design.md work-planner:WORK-PLANNER-D1, work-planner:WORK-PLANNER-D6"
---
# ADR 001: Full-product showcase running exclusively as a lab PoC

## Status

**Accepted** 2026-11-30 by the operator in `work-planner:WORK-PLANNER-D1` and
`work-planner:WORK-PLANNER-D6`; recorded as an ADR on plan closure 2026-12-01.

## Decision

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

## Why

The operator scoped the deployment as a public PoC that stays isolated from production
workloads, paging, and backups while still demonstrating the complete product on a public URL.

## Consequences

- `work-planner` image updates bump the pinned digest in `MagTer/home-server`'s
  `clusters/base/work-planner/app.yaml` (`home-server:ADR-041`), targeting `lab` only.
- Promoting `work-planner` to production requires a new plan read against all in-force
  `home-server` ADRs (backups, alerting, RAM headroom, production SOPS secret).
