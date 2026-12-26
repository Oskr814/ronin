import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Updating with one click (#1357, scripts/updates.sh), against a docker, a
// curl and a systemctl that only echo: what it accepts, in which order it
// goes, and what's left when something fails.
const ROOT = join(import.meta.dirname, '..', '..', '..');
const OLD = 'v2026.12.24-9';
const NEW = 'v2026.12.24-10';

// The API that starts is the one in .env; BROKEN doesn't.
const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$OUT/calls"
version="$(sed -n 's/^RONIN_VERSION=//p' .env* 2>/dev/null | tail -1)"
case "$*" in
  *"config ronin"*) printf 'services:\\n  ronin:\\n    environment:\\n'; sed -nE 's/^([A-Z_]+)=(.*)/      \\1: \\2/p' .env ;;
  "image inspect --format"*) echo ghcr.io/oskr814/ronin@sha256:abc ;;
  "image inspect"*) [ -e "$OUT/pulled" ] ;;
  "pull"*) [ -z "$NO_PULL" ] || { echo "$NO_PULL"; exit 1; }; touch "$OUT/pulled" ;;
  "context inspect"*) echo "\${SOCKET:-tcp://otra}" ;;
  "manifest inspect -v "*:${OLD}) [ -z "$NO_OLD" ] || exit 1; printf '{\\n"de": "la instalada"\\n}\\n' ;;
  "manifest inspect"*) printf '{\\n"de": "la nueva"\\n}\\n' ;;
  *"pull-progress.js"*) cat > "$OUT/counted" ;;
  "inspect -f {{.Config.Image}}"*) echo "ghcr.io/oskr814/ronin:${OLD}" ;;
  "inspect -f {{.RestartCount}}"*) if [ "$version" = "$FALLS" ]; then echo x >> "$OUT/falls"; wc -l < "$OUT/falls"; elif [ "$version" = "$BROKEN" ]; then echo 3; else echo 0; fi ;;
  "inspect -f {{.State.Status}} {{"*) echo "running 0" ;;
  "inspect -f {{.State.Status}}"*) echo running ;;
  *"select name from kysely_migration"*) echo 0001_a; if [ -n "$MIGRATES" ] && [ "$version" = ${NEW} ]; then echo 0002_b; fi ;;
  *" ps "*) echo contenedor ;;
esac
`;
const FAKE_CURL = `#!/usr/bin/env bash
case "$*" in *"/releases/tag/"*) exit "\${UNPUBLISHED:-0}" ;; esac
printf 'https://github.com/Oskr814/ronin/releases/tag/${NEW}'
`;
const FAKE_GH = `#!/usr/bin/env bash
case "$*" in
  "attestation verify"*) [ -z "$FORGED" ] ;;
  "attestation --help") [ -z "$OLD_GH" ] ;;
  "auth status"*) [ -z "$NO_SESSION" ] ;;
esac
`;
const FAKE_SYSTEMCTL = `#!/usr/bin/env bash
echo "systemctl $*" >> "$OUT/calls"
case "$*" in
  *"start ronin-updates-"*) exit "\${SERVICE_FAILS:-0}" ;;
  *"-p ExecMainStatus"*) echo "$SERVICE_FAILS" ;;
esac
`;

// What a server's .env has to have to be deployed (scripts/env-check.sh).
const NEEDED = ['RONIN_CONNECTIONS_KEY', 'DATABASE_URL', 'RUNNER_ID', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO', 'WEBHOOK_SECRET'];
const envOf = (version: string) => `RONIN_VERSION=${version}\n${NEEDED.map((key) => `${key}=x\n`).join('')}`;

let root: string;
// Where this installation is asked for an update.
let box: string;
const at = (...path: string[]) => join(root, ...path);

beforeEach(() => {
  box = 'updates';
  root = mkdtempSync(join(tmpdir(), 'ronin-updates-'));
  for (const dir of ['scripts', 'bin', 'out', 'updates/inbox']) mkdirSync(at(dir), { recursive: true });
  for (const script of ['image.sh', 'env-check.sh', 'local.sh', 'deploy.sh', 'runner.sh', 'updates.sh'])
    copyFileSync(join(ROOT, 'scripts', script), at('scripts', script));
  const bins = {
    docker: FAKE_DOCKER,
    curl: FAKE_CURL,
    gh: FAKE_GH,
    systemctl: FAKE_SYSTEMCTL,
    loginctl: '#!/bin/sh\necho yes\n',
    sleep: '#!/bin/sh\nexec /bin/sleep 0.01\n',
  };
  for (const [name, text] of Object.entries(bins)) {
    writeFileSync(at('bin', name), text);
    chmodSync(at('bin', name), 0o755);
  }
  writeFileSync(at('.env'), envOf(OLD));
  writeFileSync(at('out', 'calls'), '');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(action: string, env: Record<string, string> = {}) {
  const done = spawnSync('bash', [at('scripts', 'updates.sh'), action], {
    cwd: root,
    env: { HOME: root, PATH: `${at('bin')}:${process.env.PATH}`, OUT: at('out'), ...env },
    encoding: 'utf8',
  });
  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');

  return {
    code: done.status,
    out: done.stdout + done.stderr,
    calls: read(at('out', 'calls')),
    env: read(at('.env')),
    status: existsSync(at(box, 'status.json')) ? JSON.parse(read(at(box, 'status.json'))) : null,
  };
}
const ask = (text = `${NEW} ana-dev\n`) => writeFileSync(at(box, 'inbox', 'request'), text);
const update = (env: Record<string, string> = {}) => {
  ask();

  return run('run', env);
};

describe('an update asked for from the dashboard', () => {
  it('copies the database, restarts the API and then the runner, and says who asked for it', () => {
    const done = update();

    const order = ['pull -q', 'pg_dump', 'up -d --no-deps ronin', 'rm -f /var/lib', 'up -d --no-deps runner'].map((call) => done.calls.indexOf(call));
    expect(done.status).toMatchObject({ state: 'done', step: 'runs', version: NEW, from: OLD, by: 'ana-dev', origin: 'checked' });
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);
    expect(done.env).toBe(envOf(NEW));
    expect(existsSync(at(box, 'inbox', 'request'))).toBe(false);
  });

  it.each([
    ['{"de": "la instalada"}', {}],
    ['', { NO_OLD: '1' }],
  ])('counts the download without the layers of the version there is: %s', (installed, env) => {
    const done = update({ SOCKET: 'unix:///docker.sock', ...env });

    const lines = readFileSync(at('out', 'counted'), 'utf8').split('\n');
    expect(done.status.state).toBe('done');
    expect(lines.slice(0, 2)).toEqual(['{"de": "la nueva"}', installed]);
    expect(lines[2]).toContain('https://');
  });

  it('waits for the runs before restarting, on one’s own machine', () => {
    rmSync(at('.env'));
    renameSync(at('updates'), at('updates-personal'));
    box = 'updates-personal';
    writeFileSync(at('.env.personal'), `RONIN_VERSION=${OLD}\nRONIN_OWNER_LOGIN=ana-dev\nRONIN_PG_PASSWORD=x\nRONIN_CONNECTIONS_KEY=x\n`);

    const done = update();

    expect(done.status).toMatchObject({ state: 'done', step: 'restart' });
    expect(done.calls.indexOf('stop ronin')).toBeLessThan(done.calls.indexOf('up -d\n'));
    expect(readFileSync(at('.env.personal'), 'utf8')).toContain(`RONIN_VERSION=${NEW}`);
  });

  it('changes only the image of a runner, without a database', () => {
    rmSync(at('.env'));
    renameSync(at('updates'), at('updates-runner'));
    box = 'updates-runner';
    writeFileSync(at('.env.runner'), `RONIN_VERSION=${OLD}\n`);
    ask(`${NEW} \n`);

    const done = run('run');

    expect(done.status).toMatchObject({ state: 'done', step: 'restart', version: NEW, by: '' });
    expect(done.calls).toContain('-p ronin-runner -f compose.runner.yml --env-file .env.runner up -d runner');
    expect(done.calls).not.toContain('postgres');
  });

  it('asks which one with more than one installation in the folder', () => {
    writeFileSync(at('.env.runner'), `RONIN_VERSION=${OLD}\n`);

    const done = run('enable');

    expect(done.code).toBe(2);
    expect(done.out).toContain('--runner');
  });

  it('goes back to the one there was when the new one does not start', () => {
    const done = update({ BROKEN: NEW });

    expect(done.status).toMatchObject({ state: 'failed', reason: 'start', back: true });
    expect(done.env).toBe(envOf(OLD));
    expect(done.calls).not.toContain('pg_restore');
    expect(done.calls).not.toContain('--no-deps runner');
  });

  it('does not take one that answers and falls down right after for started', () => {
    const done = update({ FALLS: NEW });

    expect(done.status).toMatchObject({ state: 'failed', reason: 'start', back: true });
  });

  it('takes the database back too when the new one had changed it', () => {
    const done = update({ BROKEN: NEW, MIGRATES: '1' });

    expect(done.status).toMatchObject({ state: 'failed', reason: 'start', back: true });
    expect(done.calls.indexOf('stop ronin')).toBeLessThan(done.calls.indexOf('pg_restore'));
  });

  it.each([
    ['origin', { FORGED: '1' }],
    ['unpublished', { UNPUBLISHED: '22' }],
    ['download', { UNPUBLISHED: '6' }],
    ['download', { NO_PULL: 'sin red' }],
    ['space', { NO_PULL: 'write /var/lib: no space left on device' }],
  ])('changes nothing when it fails before that: %s', (reason, env) => {
    const done = update(env as Record<string, string>);

    expect(done.status).toMatchObject({ state: 'failed', reason });
    expect(done.env).toBe(envOf(OLD));
    expect(done.calls).not.toContain(' up -d');
  });

  it('changes nothing when .env lacks something required', () => {
    writeFileSync(at('.env'), envOf(OLD).replace('RUNNER_ID=x\n', ''));

    const done = update();

    expect(done.status).toMatchObject({ state: 'failed', reason: 'env' });
    expect(done.env).toContain(`RONIN_VERSION=${OLD}\n`);
    expect(done.calls).not.toMatch(/pg_dump|stop ronin|--no-deps/);
  });

  it('says it when the origin could not be checked', () => {
    const done = update({ OLD_GH: '1' });

    expect(done.status).toMatchObject({ state: 'done', origin: 'unchecked' });
  });

  it('brings a copy of the repository up to date first, and stops at one that is not on main', () => {
    const git = (dir: string, ...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.name=ana', '-c', 'user.email=ana@example.com', ...args], { stdio: 'pipe' }).toString();
    const origin = at('origin');
    mkdirSync(origin);
    git(origin, 'init', '-qb', 'main');
    writeFileSync(join(origin, 'Dockerfile'), '');
    git(origin, 'add', '.');
    git(origin, 'commit', '-qm', 'uno');
    git(root, 'init', '-qb', 'main');
    git(root, 'remote', 'add', 'origin', origin);
    git(root, 'pull', '-q', 'origin', 'main');
    git(origin, 'commit', '-qm', 'dos', '--allow-empty');

    const behind = update();
    const head = git(root, 'log', '-1', '--format=%s').trim();
    git(root, 'switch', '-qc', 'otra');
    writeFileSync(at('.env'), envOf(OLD));
    const other = update();

    expect(behind.status.state).toBe('done');
    expect(head).toBe('dos');
    expect(other.status).toMatchObject({ state: 'failed', reason: 'code' });
  });

  it('only goes forward', () => {
    ask('v2026.12.24-8 ana-dev\n');

    const done = run('run');

    expect(done.status).toMatchObject({ state: 'failed', reason: 'older' });
    expect(done.calls).not.toContain('pull');
  });

  it.each(['latest ana-dev', 'v2026.12.25-1;id ana-dev', '../../x', ''])('ignores what is not a version: «%s»', (text) => {
    ask(text);

    const done = run('run');

    expect(done.status).toBeNull();
    expect(done.calls).toBe('');
    expect(existsSync(at(box, 'inbox', 'request'))).toBe(false);
  });

  it('ignores a link to another file, and one asked for long ago', () => {
    writeFileSync(at('otro'), `${NEW} ana-dev\n`);
    symlinkSync(at('otro'), at(box, 'inbox', 'request'));
    const link = run('run');
    ask();
    const before = new Date(Date.now() - 20 * 60_000);
    utimesSync(at(box, 'inbox', 'request'), before, before);

    const old = run('run');

    expect([link.status, old.status]).toEqual([null, null]);
  });
});

describe.skipIf(process.platform !== 'linux')('turning it on', () => {
  it('adds a service that waits for a request, and takes it out', () => {
    const on = run('enable');
    const enabled = existsSync(at(box, 'enabled'));

    const off = run('disable');

    expect(on.code).toBe(0);
    expect(on.calls).toMatch(/systemctl (--user )?enable --now ronin-updates-\d+\.path/);
    expect(enabled).toBe(true);
    expect(off.calls).toMatch(/systemctl (--user )?disable --now ronin-updates-\d+\.path/);
    expect(existsSync(at(box, 'enabled'))).toBe(false);
  });

  it.each([
    ['an old gh', { OLD_GH: '1' }, 'versión vieja'],
    ['a gh without a session', { NO_SESSION: '1' }, 'gh auth login'],
  ])('is refused with %s, before touching anything', (_, env, said) => {
    const done = run('enable', env as Record<string, string>);

    expect(done.code).toBe(1);
    expect(done.out).toContain(said);
    expect(done.calls).not.toContain('enable --now');
    expect(existsSync(at(box, 'enabled'))).toBe(false);
  });

  it.each([
    ['3', 'la sesión de gh'],
    ['1', 'no puede usar Docker'],
  ])('is taken out when the service itself cannot work (%s)', (code, said) => {
    const done = run('enable', { SERVICE_FAILS: code });

    expect(done.code).not.toBe(0);
    expect(done.out).toContain(said);
    expect(done.calls).toMatch(/disable --now ronin-updates-/);
    expect(existsSync(at(box, 'enabled'))).toBe(false);
  });

  it('says from the service that gh cannot be used', () => {
    expect([run('run').code, run('run', { NO_SESSION: '1' }).code]).toEqual([0, 3]);
  });

  it('is refused to one that builds its own image', () => {
    writeFileSync(at('.env'), '');

    const done = run('enable');

    expect(done.code).toBe(1);
    expect(done.out).toContain('scripts/deploy.sh --version latest');
    expect(existsSync(at(box, 'enabled'))).toBe(false);
  });
});
