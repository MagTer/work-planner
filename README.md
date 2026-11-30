---
purpose: Replace the Team Planning.xlsx annual wheel and operational schedule with a TypeScript and Postgres web application.
owns: [the work-planner web application, its capacity and collision engine, its xlsx importer and exporter, its container image, and its design plan]
does_not_own: [its cluster deployment, storage, secrets and public route (home-server)]
depends_on: []
---

# work-planner

Annual wheel (*årshjul*) and operational team, deploy and vacation planning web application
replacing `Team Planning.xlsx`, built in TypeScript + PostgreSQL and deployed as a PoC at
`https://workplanner.ternstrom.net` on the `home-server` lab cluster.

- **Design & implementation plan:** [`docs/planning/WORK-PLANNER-DESIGN.md`](./docs/planning/WORK-PLANNER-DESIGN.md) (`key: WORK-PLANNER`, signed 2026-11-30).
- **Zero real personal data in git:** this repository is public by design (`work-planner:WORK-PLANNER-D2`); tests, CI and the canonical demo run on deterministic synthetic seed data, and public `.xlsx` imports scrub personal names automatically.

## Local development

Requires Node.js 22+:

```bash
npm ci --ignore-scripts
npm run typecheck
npm test
npm run build
```

Run the API server and Vite dev server in separate terminals:

```bash
npm run dev:server
npm run dev:client
```
