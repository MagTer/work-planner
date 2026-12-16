---
purpose: Replace the Team Planning.xlsx annual wheel and operational schedule with a TypeScript and Postgres web application.
owns: [the work-planner web application, its capacity and collision engine, its xlsx importer and exporter, its container image, and its architecture decision records]
does_not_own: [its cluster deployment, storage, secrets and public route (home-server)]
depends_on: []
---

# work-planner

Annual wheel (*årshjul*) and operational team, deploy and vacation planning web application
replacing `Team Planning.xlsx`, built in TypeScript + PostgreSQL and deployed on the
home-server production cluster at `https://workplanner.ternstrom.net` (`work-planner:ADR-001`;
a lab PoC until 2026-12-16).

- **Architecture decisions:** [`docs/decisions/`](./docs/decisions/) (`work-planner:ADR-001`..`work-planner:ADR-005`).
- **Archived design & build record:** [`docs/planning/archive/2026-12-01-work-planner-design.md`](./docs/planning/archive/2026-12-01-work-planner-design.md) (`key: WORK-PLANNER`, closed 2026-12-01).
- **Zero real personal data in git:** this repository is public by design (`work-planner:ADR-002`); tests, CI and the canonical demo run on deterministic synthetic seed data, and public `.xlsx` imports scrub personal names automatically.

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
