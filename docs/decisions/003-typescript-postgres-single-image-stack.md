---
status: accepted
date: 2026-11-30
scope: [work-planner]
rule: Build work-planner as a single TypeScript and PostgreSQL 16 repository shipping one hardened non-root container image, with deterministic capacity and collision judgements in shared TypeScript code rather than client heuristics.
source: "work-planner/docs/planning/archive/2026-12-01-work-planner-design.md work-planner:WORK-PLANNER-D3..D5"
---
# ADR 003: Single-repo TypeScript + PostgreSQL 16 stack with deterministic shared engine

## Status

**Accepted** 2026-11-30 by the operator in `work-planner:WORK-PLANNER-D3..D5`; recorded as an ADR
on plan closure 2026-12-01.

## Decision

`work-planner` lives in a single repository (`src/shared`, `src/server`, `src/client`) building
one multi-stage container image (`node:22-alpine`, numeric `USER 1001:1001`, port `8000`,
compatible with `readOnlyRootFilesystem: true` and `capabilities.drop: ["ALL"]`):

- **Shared (`src/shared`):** TypeScript domain types, Zod schemas, deterministic capacity,
  rotation, recurrence and collision engine, and deterministic name anonymizer.
- **Backend (`src/server`):** Fastify 5 + Drizzle ORM (`postgres.js`) against PostgreSQL 16
  with `pg_advisory_lock`-guarded startup SQL migrations, Pino JSON stdout logging without PII
  or secrets, `/health` distinguishing `200` (DB ok) from `503` (DB fault), and bounded
  pure-TS ZIP/XML `.xlsx` import/export (`fflate` + `fast-xml-parser`).
- **Frontend (`src/client`):** React 19 + TypeScript + Vite + Tailwind CSS v4 + TanStack
  Query, providing both the macro annual wheel (*Årshjul* / swimlane) and micro operational
  timeline. The client never compares capacity against floors itself; severity and warning
  colours come strictly from engine findings.

## Why

Sharing the domain engine between server and client eliminates Excel-style formula drift and
ensures the absence grid, timeline, and annual wheel render the exact same availability and
collision judgements that unit tests verify.

## Consequences

- Every rule change in `src/shared/engine/` is covered by deterministic unit tests and
  propagates automatically to API responses, timeline views, and the annual wheel.
- Container releases are tagged `vX.Y.Z` matching `package.json`, built for `linux/amd64` with
  `provenance: false`, and published to `ghcr.io/magter/work-planner`.
