---
status: accepted
date: 2026-12-27
scope: [work-planner]
rule: "A Dependabot npm patch or minor update in the root directory merges itself once the required checks are green. It waits for a person when it is a major (by Dependabot's update type or by the lockfile), another ecosystem or directory, or unreadable; adds a package or an install script; moves a package in automerge_hold (@fontsource-variable/inter, @tailwindcss/vite, tailwindcss, vite, drizzle-kit, tsx), an entry the checks would not still install without those packages (a package for another platform follows the one that lists it), a link entry, or an entry that has an install script; or when automerge_hold cannot be read from the default branch. Every push to a Dependabot pull request disarms auto-merge first, and so does a hold; action pins wait for a person, and a release stays a person's."
source: "the operator's signature of agent-config/docs/planning/2026-11-12-dependency-updates-decided-by-tests.md (unit agent-config:DEPENDENCY-UPDATES-U14) and agent-config:ADR-028; the job's detail is homey-mspa:ADR-001's, the hold list is the building session's, from the measurement below"
---
# ADR 006: Dependabot security updates merge themselves

## Status

**Accepted** 2026-12-27. agent-config:ADR-028 sets what every such job must keep; this records
how this repository's job does it and where its hold list comes from.

## Decision

Two jobs in `.github/workflows/ci.yml`, run by `src/ci/automergeJob.test.ts`. Their shell is
homey-mspa's (homey-mspa:ADR-001); a fix in one is worth carrying to the other.

- **`disarm`** runs on every push to a pull request Dependabot authored, whoever pushed, waits
  for nothing, uses no action and runs `gh pr merge --disable-auto`. An arming outlives the push
  it was made for.
- **`automerge`** needs `disarm` and `test`, and runs only when Dependabot also triggered the run
  and the branch is under `dependabot/npm_and_yarn/`. A `pull_request` run uses the pull
  request's own `ci.yml`, so without the prefix an action pin pull request would run its moved,
  unapproved action with the write token. **Any job given a write token here must stay off pin
  pull requests in its `if:`, or run no action.** It arms `gh pr merge --auto`, pinned to the
  head it judged, so `test` and `review` still decide.
- `automerge_hold` is read from the default branch through the API when the step runs, so no
  pull request widens its own and a re-run does not read an old one. A change to the list does
  not disarm a pull request that is already armed.
- A moved entry waits unless the checks would still install it with every held package taken
  away (agent-config:DEPENDENCY-UPDATES-D11's outcome). The job reads that from the merged
  lockfile on each run: a walk from the direct dependencies that never goes through a held
  package, never counts an optional peer dependency (npm does not install it for the package
  that names it), and does not go below a package built for another platform than linux, x64,
  glibc. The platform package itself follows the one that lists it. A moved link entry waits,
  since the walk does not follow it, and so does a moved entry with an install script.
- The other reading of agent-config:DEPENDENCY-UPDATES-D11, that what the code imports without
  declaring counts as declared, has no case here: the imports, CSS `@import`s and `types=`
  references in the tracked sources name no package that `package.json` does not declare (read
  2026-12-27).
- A major is read from the lockfile's entries as well as from Dependabot's update type. A `0.x`
  minor is not counted as a major.
- There is no npm entry in `dependabot.yml`, and agent-config:ADR-028 adds none: npm updates
  arrive only as security updates.

## The hold list

Measured 2026-12-27 in a copy of the tree: each direct dependency's code, types, CSS and fonts
made unusable, one at a time, then `npm run typecheck`, `npm test`, `npm run build` and the
Playwright suite (in `mcr.microsoft.com/playwright:v1.65.1-noble`, against PostgreSQL 16.14).
A package that turns one of them red is loaded by the required `test` job. The packages that
write the shipped JavaScript, stylesheet or fonts were also broken quietly, so that they load
and produce less or nothing.

| Package | Broken how | Went red |
| --- | --- | --- |
| `fastify`, `@fastify/cookie`, `@fastify/static`, `drizzle-orm`, `fast-xml-parser`, `fflate`, `postgres`, `zod`, `@tanstack/react-query` | unusable | typecheck, test, build, e2e |
| `vite` | unusable | typecheck, test, build, e2e |
| `vite` | every colour dropped from the CSS it wrote | **nothing** |
| `react`, `react-dom` | unusable | build, e2e (`react` also test) |
| `typescript` | unusable | typecheck, build, e2e |
| `typescript` | every `.js` it emits throws | e2e |
| `vitest` | unusable | typecheck, test |
| `@playwright/test` | unusable | typecheck, e2e |
| `@vitejs/plugin-react` | unusable | typecheck, build, e2e |
| `@vitejs/plugin-react` | plugin does nothing | nothing; the built JavaScript is byte for byte the same |
| `@types/node`, `@types/react`, `@types/react-dom` | unusable | typecheck, build |
| `@fontsource-variable/inter` | unusable | build, e2e |
| `@fontsource-variable/inter` | stylesheet emptied: no font ships | **nothing** |
| `tailwindcss` | unusable | build, e2e |
| `tailwindcss` | stylesheet emptied | e2e |
| `tailwindcss` | theme layer removed: CSS 49 kB → 16 kB | **nothing** |
| `tailwindcss` | base layer removed | **nothing** |
| `@tailwindcss/vite` | unusable | typecheck, build, e2e |
| `@tailwindcss/vite` | plugin does nothing | e2e |
| `@tailwindcss/vite` | every colour dropped from the built CSS | **nothing** |
| `drizzle-kit` | unusable | typecheck only (the types `drizzle.config.ts` imports) |
| `tsx` | unusable | **nothing** |

| Entry | Source |
| --- | --- |
| `@fontsource-variable/inter` | The image can ship without the UI font (work-planner:ADR-005) with every check green: the emptied stylesheet above. |
| `tailwindcss` | It writes the stylesheet that ships, and no check judges styling: the removed layers above. |
| `@tailwindcss/vite` | The same: the dropped colours above. |
| `vite` | The same: it writes the client bundle and the stylesheet, and the dropped colours above passed. |
| `drizzle-kit` | No required check runs it; only its types are read. A person runs it to write the migrations in `drizzle/`, which ship in the image. |
| `tsx` | No required check loads it: the run above. `npm run dev:server` does, and `drizzle-kit`, which depends on it. |

`@vitejs/plugin-react` is not held: a plugin that did nothing left the build as it was.

What only a held package needs waits with it, `rolldown`, `lightningcss`, `postcss`, `jiti`,
`@tailwindcss/node` and `@esbuild-kit/*` among them. The job works that out from the lockfile on
each run, so no list of them is kept.

Holding `vite` is the building session's choice, from the run above. Its price is that a `vite`
security update, and one of what only `vite` needs, waits for a person.

## `--ignore-scripts` and the image

CI and both `npm ci` steps of the `Dockerfile` use `--ignore-scripts`, so no dependency's install
script runs in a check or in the image build. An update cannot change the image through one. A
package that came to need its script would be built the same way in `test` as in the image, so
this opens no difference between them. A new or moved install script would still run on a
machine where someone installs without the flag, so the job holds it.

## Accepted risk and what is not known

- **Styling is not checked.** The hold list keeps the packages that write the stylesheet with a
  person; a new check of the styles would be the way to let them merge.
- **The image is built but never started** by `test`. The e2e suite runs the server from a tree
  with every dev dependency, not from the image's `npm ci --omit=dev`.
- "Went red" shows that a check loads a package, not that it would catch every fault in it.
  Transitive packages were not broken one by one: one that is reachable is not proven loaded.
- The binaries for other systems (macOS, Windows, other processors) follow the package that
  lists them and merge with no check having installed them.
- The runner is taken to be glibc, but `docker build` in `test` installs on Alpine (musl). What
  only a musl package needs therefore waits although the image build would install it: a hold
  too many, never a merge too many.
- A compromised upstream patch or minor that passes the checks and adds nothing reaches `main`
  with no person behind it, and the next release. The release stays a person's (a `v*` tag, and
  the digest pin in `home-server`).
- A merge made with `GITHUB_TOKEN` starts no run on `main`, and the gate's checks are not strict,
  so two such merges can break `main` together. `release.yml` runs typecheck, tests and build on
  the tag, not the e2e suite.
- `disarm` is not a required check. If it fails, or starts later than the checks finish, an
  earlier arming stands. A person who turns auto-merge on for a held pull request loses it at its
  next push or a re-run of its jobs; merge with the button instead.
- **Not observed live** (2026-12-27): no Dependabot npm pull request has run these jobs. The held
  and merged cases are replayed by the test, on a synthetic lockfile and on this repository's.
  The two `if:` conditions are replayed by evaluating them as JavaScript. That GitHub refuses an
  arming for a head that is no longer the pull request's (`--match-head-commit`) is read from the
  command, not measured. That the token may arm and disarm, what `dependabot/fetch-metadata` puts
  out, and whether `pr-gate`'s `require_extra_approval_for_unattributed_changes` stops the merge
  all show on the first one.
