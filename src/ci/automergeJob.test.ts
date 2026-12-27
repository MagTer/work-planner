import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Runs the shell steps of the `disarm` and `automerge` jobs as written in the workflow,
// against a throwaway repository and a `gh` stand-in that only remembers whether
// auto-merge is armed. It cannot see GitHub: that the token may arm and disarm, that a moved
// head is refused, and what dependabot/fetch-metadata puts out, show only on a real Dependabot
// pull request. The jobs' `if:` is evaluated here as JavaScript, not by GitHub.

const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');

function job(name: string): string {
  const found = new RegExp(`^  ${name}:\\n((?:    .*\\n|\\s*\\n)+)`, 'm').exec(workflow);
  if (!found) throw new Error(`no job ${name}`);
  return found[1]!;
}

function script(name: string): string {
  const found = /^ {8}run: \|\n((?: {10}.*\n|\s*\n)+)/m.exec(job(name));
  if (!found) throw new Error(`no run block in ${name}`);
  return found[1]!.replace(/^ {10}/gm, '');
}

// The jobs run on ubuntu-latest. A contributor without these tools skips; CI never does.
const runnable = ['bash', 'jq', 'git'].every((tool) => spawnSync(tool, ['--version']).status === 0);

const GH_STUB = `#!/usr/bin/env bash
echo "$*" >> "$STUB/calls"
[ -e "$STUB/broken" ] && [ "$2" = view ] && exit 1
case "$*" in
  "pr view "*) cat "$STUB/armed" ;;
  "api "*"/contents/.agent-config.json?ref=main") cat "$STUB/config" ;;
  "pr merge --disable-auto "*) [ -e "$STUB/stuck" ] || echo false > "$STUB/armed" ;;
  "pr merge --auto "*) echo true > "$STUB/armed" ;;
  *) exit 2 ;;
esac
`;

type Lock = Record<string, Record<string, unknown>>;

/** What dependabot/fetch-metadata says about a patch bump of fastify. */
const PATCH_EVENT = {
  ECOSYSTEM: 'npm_and_yarn',
  UPDATE_TYPE: 'version-update:semver-patch',
  NAMES: 'fastify',
  DIRECTORY: '/',
};

const BASE: Lock = {
  '': {
    dependencies: { fastify: '*' },
    devDependencies: {
      tailwindcss: '*',
      '@tailwindcss/vite': '*',
      '@types/node': '*',
      vite: '*',
    },
  },
  // fastify stands for a package the checks load: what it needs is loaded too, an optional
  // peer is not.
  'node_modules/fastify': {
    version: '5.3.2',
    optionalDependencies: { fsevents: '*', '@x/native': '*' },
    peerDependencies: { '@tailwindcss/node': '*', 'needed-peer': '*' },
    peerDependenciesMeta: { '@tailwindcss/node': { optional: true } },
  },
  'node_modules/needed-peer': { version: '1.0.0' },
  // A package for another platform than the runner's, and what only it needs.
  'node_modules/@x/native': { version: '1.0.0', os: ['darwin'], dependencies: { 'native-helper': '*' } },
  'node_modules/native-helper': { version: '1.0.0' },
  'node_modules/vite': { version: '8.4.0' },
  'node_modules/tailwindcss': { version: '4.1.4' },
  'node_modules/@tailwindcss/vite': { version: '4.1.4', dependencies: { '@tailwindcss/node': '*' } },
  'node_modules/@tailwindcss/node': { version: '4.1.4' },
  'node_modules/@types/node': { name: 'node-types-alias', version: '22.15.2' },
  'node_modules/fsevents': { version: '2.3.3', hasInstallScript: true },
};

function bump(key: string, extra: Record<string, unknown> = {}, base: Lock = BASE): Lock {
  const [major, minor, patch] = String(base[key]?.version).split('.');
  return { ...base, [key]: { ...base[key], version: `${major}.${minor}.${parseInt(patch ?? '', 10) + 1}`, ...extra } };
}

/** native-helper bumped, with @x/native built for the given platform. */
function helperOf(platform: Record<string, string[]>): Lock {
  const native = { version: '1.0.0', dependencies: { 'native-helper': '*' }, ...platform };
  return { ...bump('node_modules/native-helper'), 'node_modules/@x/native': native };
}

const HOLD = JSON.parse(readFileSync(join(root, '.agent-config.json'), 'utf8')) as { automerge_hold: string[] };
const REAL = (JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as { packages: Lock }).packages;

describe.skipIf(!runnable && !process.env.CI)('the Dependabot auto-merge jobs', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wp-automerge-'));
    mkdirSync(join(dir, 'bin'));
    mkdirSync(join(dir, 'repo'));
    mkdirSync(join(dir, 'tmp'));
    writeFileSync(join(dir, 'bin/gh'), GH_STUB);
    chmodSync(join(dir, 'bin/gh'), 0o755);
    writeFileSync(join(dir, 'armed'), 'false\n');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const env = (extra: Record<string, string> = {}) => ({
    PATH: `${join(dir, 'bin')}${delimiter}${process.env.PATH}`,
    HOME: dir,
    TMPDIR: join(dir, 'tmp'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
    STUB: dir,
    REPO: 'owner/app',
    DEFAULT_BRANCH: 'main',
    PR_URL: 'https://example.invalid/pull/1',
    ...extra,
  });

  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: join(dir, 'repo'), env: env(), encoding: 'utf8', stdio: 'pipe' }).trim();

  /** A merge commit of a head onto main, as actions/checkout leaves a pull request. */
  function pullRequest(head: Lock | string, config: unknown = HOLD, base: Lock = BASE): string {
    const write = (file: string, content: unknown) =>
      writeFileSync(join(dir, 'repo', file), typeof content === 'string' ? content : JSON.stringify(content));
    git('init', '-q', '-b', 'main');
    write('package-lock.json', { packages: base });
    // What the default branch serves now, which the job asks the API for.
    if (config !== null) {
      writeFileSync(join(dir, 'config'), typeof config === 'string' ? config : JSON.stringify(config));
    }
    git('add', '.');
    git('commit', '-qm', 'base');
    git('switch', '-qc', 'pr');
    write('package-lock.json', typeof head === 'string' ? head : { packages: head });
    git('commit', '-qam', 'bump', '--allow-empty');
    const sha = git('rev-parse', 'HEAD');
    git('switch', '-q', 'main');
    git('merge', '-q', '--no-ff', 'pr', '-m', 'merge');
    return sha;
  }

  function run(name: string, extra: Record<string, string> = {}) {
    const result = spawnSync('bash', ['-e', '-c', script(name)], {
      cwd: join(dir, 'repo'),
      env: env(extra),
      encoding: 'utf8',
    });
    return { status: result.status, out: result.stdout + result.stderr };
  }

  const armed = () => readFileSync(join(dir, 'armed'), 'utf8').trim();
  const calls = () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8') : '');

  /** Both jobs, in the order `needs:` gives them. */
  function push(head: Lock | string, overrides: Record<string, string> = {}, config?: unknown) {
    const sha = pullRequest(head, config);
    expect(run('disarm').status).toBe(0);
    return run('automerge', { ...PATCH_EVENT, HEAD_SHA: sha, ...overrides });
  }

  const patch = bump('node_modules/fastify');

  it('arms a patch bump that only moves versions, pinned to the head it judged', () => {
    const result = push(patch);
    expect(result).toEqual({ status: 0, out: expect.stringContaining('armed: merges') });
    expect(armed()).toBe('true');
    expect(calls()).toContain(`pr merge --auto --merge --match-head-commit ${git('rev-parse', 'pr')} `);
  });

  const held: [string, Lock | string, Record<string, string>, unknown, string][] = [
    ['tailwindcss moved in the lockfile only', bump('node_modules/tailwindcss'), {}, undefined, 'tailwindcss is in automerge_hold'],
    ['a held name Dependabot reports', patch, { NAMES: 'fastify, @tailwindcss/vite' }, undefined, '@tailwindcss/vite is in'],
    ['a held alias by its own name', bump('node_modules/@types/node'), {}, { automerge_hold: ['node-types-alias'] }, 'node-types-alias is in'],
    ['a major', patch, { UPDATE_TYPE: 'version-update:semver-major' }, undefined, 'update type'],
    ['an unknown update type', patch, { UPDATE_TYPE: '' }, undefined, "update type 'unknown'"],
    ['an action pin', patch, { ECOSYSTEM: 'github_actions' }, undefined, 'ecosystem'],
    ['another directory', patch, { DIRECTORY: '/elsewhere' }, undefined, 'directory'],
    ['no dependency names', patch, { NAMES: '' }, undefined, 'no dependency names'],
    ['a major Dependabot calls a patch', bump('node_modules/fastify', { version: '6.0.0' }), {}, undefined, 'a major in the lockfile'],
    ['what only a held package needs', bump('node_modules/@tailwindcss/node'), {}, undefined, 'no check sees it: node_modules/@tailwindcss/node'],
    ['a moved entry with an install script', bump('node_modules/fsevents'), {}, undefined, 'no check sees it: node_modules/fsevents'],
    ['what only a package for another system needs', bump('node_modules/native-helper'), {}, undefined, 'no check sees it: node_modules/native-helper'],
    ['what only a package for another processor needs', helperOf({ cpu: ['arm64'] }), {}, undefined, 'no check sees it: node_modules/native-helper'],
    ['what only a package for another libc needs', helperOf({ libc: ['musl'] }), {}, undefined, 'no check sees it: node_modules/native-helper'],
    ['what only a package that excludes the runner needs', helperOf({ os: ['!linux'] }), {}, undefined, 'no check sees it: node_modules/native-helper'],
    ['a moved link, which the walk does not follow', bump('node_modules/needed-peer', { link: true }), {}, undefined, 'no check sees it: node_modules/needed-peer'],
    ['a hold entry with a wildcard', patch, {}, { automerge_hold: ['@babel/*'] }, 'no usable automerge_hold'],
    ['a new package', { ...patch, 'node_modules/left-pad': { version: '1.0.0' } }, {}, undefined, 'new packages: node_modules/left-pad'],
    ['a new install script', bump('node_modules/fastify', { hasInstallScript: true }), {}, undefined, 'new install scripts'],
    ['an empty lockfile', '', {}, undefined, 'head lockfile does not parse'],
    ['no config file', patch, {}, null, 'no readable .agent-config.json'],
    ['no hold key', patch, {}, { review_path: 'pr' }, 'no usable automerge_hold'],
    ['an empty config file', patch, {}, '', 'no usable automerge_hold'],
    ['a hold key that is no array', patch, {}, { automerge_hold: 'tailwindcss' }, 'no usable automerge_hold'],
    ['a hold entry with a space', patch, {}, { automerge_hold: ['tail wind'] }, 'no usable automerge_hold'],
  ];

  it.each(held)('holds %s, and leaves an earlier arming disarmed', (_case, head, extra, config, reason) => {
    writeFileSync(join(dir, 'armed'), 'true\n');
    const result = push(head, extra, config);
    expect(result.out).toContain(`waits for a person:`);
    expect(result.out).toContain(reason);
    expect(result.status).toBe(0);
    expect(armed()).toBe('false');
    expect(calls()).toContain('pr merge --disable-auto');
    expect(calls()).not.toContain('pr merge --auto');
  });

  it.each<[string, Lock]>([
    ['a peer that is not optional', bump('node_modules/needed-peer')],
    ['a package for another system, which follows the one that lists it', bump('node_modules/@x/native')],
    ['what a package for the runner needs', helperOf({ os: ['linux'], cpu: ['x64'], libc: ['glibc'] })],
    ['what a package that excludes another system needs', helperOf({ os: ['!win32'] })],
  ])('arms %s', (_case, head) => {
    expect(push(head).out).toContain('armed: merges');
    expect(armed()).toBe('true');
  });

  // The same judgement on this repository's own lockfile and hold list.
  const realPush = (key: string) => {
    const sha = pullRequest(bump(key, {}, REAL), HOLD, REAL);
    const name = key.split('node_modules/').pop()!;
    return run('automerge', { ...PATCH_EVENT, NAMES: name, HEAD_SHA: sha });
  };

  it('arms a patch of fastify in the real lockfile', () => {
    expect(realPush('node_modules/fastify').out).toContain('armed: merges');
  });

  it.each(HOLD.automerge_hold)('holds a patch of %s in the real lockfile', (name) => {
    expect(realPush(`node_modules/${name}`).out).toContain(`${name} is in automerge_hold`);
  });

  it.each(['node_modules/@tailwindcss/node', 'node_modules/jiti'])(
    'holds %s, which only a held package needs, in the real lockfile',
    (key) => {
      expect(realPush(key).out).toContain(`no check sees it: ${key}`);
    },
  );

  it('takes the hold list the default branch serves, not the one in the old merge commit', () => {
    // "Re-run job" on automerge alone: armed by the earlier run, and no disarm before it.
    const sha = pullRequest(patch);
    writeFileSync(join(dir, 'armed'), 'true\n');
    writeFileSync(join(dir, 'config'), JSON.stringify({ automerge_hold: ['fastify'] }));
    const result = run('automerge', { ...PATCH_EVENT, HEAD_SHA: sha });
    expect(result.out).toContain('fastify is in automerge_hold');
    expect(result.status).toBe(0);
    expect(armed()).toBe('false');
  });

  it.each(['stuck', 'broken'])('fails a hold when auto-merge may still be armed (gh %s)', (fault) => {
    const sha = pullRequest(patch);
    writeFileSync(join(dir, 'armed'), 'true\n');
    writeFileSync(join(dir, fault), '');
    writeFileSync(join(dir, 'config'), JSON.stringify({ automerge_hold: ['fastify'] }));
    const result = run('automerge', { ...PATCH_EVENT, HEAD_SHA: sha });
    expect(result.status).not.toBe(0);
    expect(calls()).toContain('pr merge --disable-auto');
  });

  it('holds a checkout that is not the merge of the event head', () => {
    const result = push(patch, { HEAD_SHA: '0'.repeat(40) });
    expect(result.out).toContain('not the merge of this head');
    expect(armed()).toBe('false');
  });

  it('disarms when the armed state cannot be read', () => {
    pullRequest(patch);
    writeFileSync(join(dir, 'armed'), 'true\n');
    writeFileSync(join(dir, 'broken'), '');
    expect(run('disarm').status).not.toBe(0);
    expect(calls()).toContain('pr merge --disable-auto');
    expect(armed()).toBe('false');
  });

  it('fails when auto-merge stays armed', () => {
    pullRequest(patch);
    writeFileSync(join(dir, 'armed'), 'true\n');
    writeFileSync(join(dir, 'stuck'), '');
    expect(run('disarm').status).not.toBe(0);
  });

  it('runs no action on an action pin pull request with a write token', () => {
    // The run uses the pull request's own ci.yml, so a moved pin would run here before the
    // script judges the ecosystem. Only the branch name keeps the job from starting.
    expect(job('disarm')).not.toContain('uses:');
    expect(starts('automerge', { head_ref: 'dependabot/github_actions/actions/checkout-7.0.2' })).toBe(false);
  });

  /** A job's `if:`, evaluated against a Dependabot npm pull request with `change` applied. */
  function starts(name: string, change: Record<string, string> = {}): boolean {
    const expression = /^ {4}if: (.+)$/m.exec(job(name))?.[1];
    if (!expression) throw new Error(`no if: in ${name}`);
    const { author = 'dependabot[bot]', ...rest } = change;
    const github = {
      event_name: 'pull_request',
      actor: 'dependabot[bot]',
      head_ref: 'dependabot/npm_and_yarn/fastify-5.3.3',
      event: { pull_request: { user: { login: author } } },
      ...rest,
    };
    const startsWith = (value: string, prefix: string) => value.startsWith(prefix);
    return new Function('github', 'startsWith', `return ${expression.replace(/==/g, '===')};`)(github, startsWith) as boolean;
  }

  it.each<[string, Record<string, string>, boolean, boolean]>([
    ['a Dependabot npm push', {}, true, true],
    ['an action pin pull request', { head_ref: 'dependabot/github_actions/x-1.0.1' }, true, false],
    ["a person's push to a Dependabot branch", { actor: 'someone' }, true, false],
    ["a person's pull request", { author: 'someone' }, false, false],
    ['a push to main', { event_name: 'push' }, false, false],
  ])('on %s starts the jobs as it should', (_case, change, disarms, arms) => {
    expect(starts('disarm', change)).toBe(disarms);
    expect(starts('automerge', change)).toBe(arms);
  });

  it('disarms without waiting for any check, and arms only after the required one', () => {
    expect(job('disarm')).not.toContain('needs:');
    expect(job('automerge')).toContain('needs: [disarm, test]');
  });
});
