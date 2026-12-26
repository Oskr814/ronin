import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Taking ronin out of a machine (scripts/uninstall.sh), against a docker that
// only echoes: what goes, what stays, and when it touches nothing.
const ROOT = join(import.meta.dirname, '..', '..', '..');

const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$OUT/calls"
case "$*" in
  *"config --images") echo postgres:16-alpine ;;
  *config) printf 'name: ronin-personal\\nservices: {}\\n' ;;
  "ps -a"*) echo "\${FOLDER:-$PWD}" ;;
  "volume ls"*) echo ronin-personal_postgres-data ;;
  "image ls"*) printf 'ghcr.io/oskr814/ronin:v2026.12.24-1\\nghcr.io/oskr814/ronin:<none>\\n' ;;
  *" down"*) exit "\${DOWN:-0}" ;;
esac
`;

let root: string;
const at = (...path: string[]) => join(root, ...path);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ronin-uninstall-'));
  for (const dir of ['scripts', 'bin', 'out', 'updates-personal/inbox', 'backups/2026-12-24']) mkdirSync(at(dir), { recursive: true });
  for (const script of ['image.sh', 'uninstall.sh']) copyFileSync(join(ROOT, 'scripts', script), at('scripts', script));
  writeFileSync(at('scripts', 'updates.sh'), 'echo "updates.sh $*" >> "$OUT/calls"\n');
  writeFileSync(at('bin', 'docker'), FAKE_DOCKER);
  chmodSync(at('bin', 'docker'), 0o755);
  writeFileSync(at('.env.personal'), 'RONIN_VERSION=v2026.12.24-1\n');
  writeFileSync(at('out', 'calls'), '');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}) {
  const done = spawnSync('bash', [at('scripts', 'uninstall.sh'), ...args], {
    cwd: root,
    env: { HOME: root, PATH: `${at('bin')}:${process.env.PATH}`, OUT: at('out'), ...env },
    encoding: 'utf8',
  });

  return { code: done.status, out: done.stdout + done.stderr, calls: readFileSync(at('out', 'calls'), 'utf8') };
}
const REMOVES = / down|image rm|volume rm|updates\.sh/;

describe('taking ronin out of a machine', () => {
  it('leaves its data and its .env, and says how to start it again', () => {
    const done = run(['--yes']);

    expect(done.code).toBe(0);
    expect(done.calls).toContain('compose -f compose.local.yml --env-file .env.personal down\n');
    expect(done.calls).toContain('image rm ghcr.io/oskr814/ronin:v2026.12.24-1');
    expect(done.calls).not.toMatch(/--volumes|volume rm|<none>/);
    expect(existsSync(at('.env.personal'))).toBe(true);
    expect(done.out).toContain('con lo que tenía: scripts/local.sh');
  });

  it('takes its data out too when asked, but never the backups', () => {
    const done = run(['--data', '--yes']);

    expect(done.out).toContain('ronin-personal_postgres-data');
    expect(done.calls).toContain('down --volumes');
    expect(done.calls).toContain('volume rm ronin-personal_postgres-data');
    expect([existsSync(at('.env.personal')), existsSync(at('updates-personal')), existsSync(at('backups/2026-12-24'))]).toEqual([false, false, true]);
  });

  it('says it when a server has no backup to go back to', () => {
    rmSync(at('backups'), { recursive: true });
    rmSync(at('.env.personal'));
    writeFileSync(at('.env'), 'RONIN_VERSION=v2026.12.24-1\n');

    const done = run(['--data', '--yes']);

    expect(done.code).toBe(0);
    expect(done.out).toContain('No hay ningún respaldo');
    expect(existsSync(at('.env'))).toBe(false);
  });

  it('takes out the service that updates it before its containers', () => {
    writeFileSync(at('updates-personal', 'enabled'), '');

    const { calls } = run(['--yes']);

    expect(calls).toContain('updates.sh disable --personal');
    expect(calls.indexOf('updates.sh disable')).toBeLessThan(calls.indexOf(' down'));
  });

  it.each([
    ['nobody confirms it', [], {}, 'hace falta confirmarlo'],
    ['the one that runs is another folder’s', ['--yes'], { FOLDER: tmpdir() }, `la de ${tmpdir()}`],
    ['the folder has none of that kind', ['--yes', '--runner'], {}, 'falta .env.runner'],
    ['an option is not known', ['--all'], {}, 'Uso:'],
  ])('touches nothing when %s', (_, args, env, said) => {
    const done = run(args, env);

    expect(done.code).not.toBe(0);
    expect(done.out).toContain(said);
    expect(done.calls).not.toMatch(REMOVES);
    expect(existsSync(at('.env.personal'))).toBe(true);
  });

  it('touches nothing in the middle of an update, nor with two installations and no flag', () => {
    writeFileSync(at('updates-personal', 'status.json'), '{"state":"going","step":"backup"}');
    const updating = run(['--yes']);
    writeFileSync(at('.env'), '');

    const two = run(['--yes']);

    expect(updating.out).toContain('hay una actualización en curso');
    expect(two.out).toContain('hay más de una instalación');
    expect(two.calls).not.toMatch(REMOVES);
  });

  it('keeps the credentials when the containers could not be taken out', () => {
    const done = run(['--data', '--yes'], { DOWN: '1' });

    expect(done.code).not.toBe(0);
    expect(done.calls).not.toContain('volume rm');
    expect(existsSync(at('.env.personal'))).toBe(true);
  });
});
