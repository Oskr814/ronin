import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// scripts/backup.sh and restore.sh against a docker that only echoes: what
// the backup leaves on disk, and what the restore hands to Postgres and to
// the data volume. Needs age, as the scripts do.
const SCRIPTS = join(import.meta.dirname, '..', '..', '..', 'scripts');
const hasAge = (() => {
  try {
    execFileSync('age', ['--version']);
    return true;
  } catch {
    return false;
  }
})();

// What each `docker compose …` prints, or where it writes what it reads.
const FAKE_DOCKER = `#!/usr/bin/env bash
args="$*"
echo "$args" >> "$OUT/../docker"
case "$args" in
  "compose ps -q postgres") echo pg ;;
  *"pg_dump"*) printf 'LA-BASE' ;;
  *"-czf - -C /data ."*) printf 'LOS-ARCHIVOS' ;;
  *"images -q ronin"*) echo img ;;
  *"pg_restore"*) bash -c "\${@: -1}" ;;
  *"tar -xzf - -C /data"*) cat > "$OUT/archivos" ;;
esac
`;
const FAKE_PG_RESTORE = '#!/usr/bin/env bash\ncat\n[ -z "$BROKEN" ]\n';
const FAKE_PSQL = '#!/usr/bin/env bash\ncat > "$OUT/base"\n';

let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));

function install(env: string): { dir: string; run: (script: string, args: string[], extra?: Record<string, string>) => string } {
  root = mkdtempSync(join(tmpdir(), 'ronin-backup-'));
  const dir = join(root, 'ronin');
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  for (const script of ['backup.sh', 'restore.sh', 'image.sh']) copyFileSync(join(SCRIPTS, script), join(dir, 'scripts', script));
  mkdirSync(join(root, 'bin'));
  for (const [name, text] of Object.entries({ docker: FAKE_DOCKER, pg_restore: FAKE_PG_RESTORE, psql: FAKE_PSQL })) {
    writeFileSync(join(root, 'bin', name), text);
    chmodSync(join(root, 'bin', name), 0o755);
  }
  mkdirSync(join(root, 'out'));
  writeFileSync(join(dir, '.env'), env);
  // A copy of the repository: it can build.
  writeFileSync(join(dir, 'Dockerfile'), '');
  const run = (script: string, args: string[], extra: Record<string, string> = {}) =>
    execFileSync('bash', [join(dir, 'scripts', script), ...args], {
      env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, OUT: join(root, 'out'), ...extra },
      encoding: 'utf8',
      stdio: 'pipe',
    });
  return { dir, run };
}

describe.skipIf(!hasAge)('encrypted backups', () => {
  it('writes only age files, and the restore opens them with the private key', () => {
    const key = join(mkdtempSync(join(tmpdir(), 'ronin-key-')), 'key.txt');
    execFileSync('age-keygen', ['-o', key], { stdio: 'pipe' });
    const recipient = execFileSync('age-keygen', ['-y', key], { encoding: 'utf8' }).trim();
    const { dir, run } = install(`BACKUP_AGE_RECIPIENTS=${recipient}\nSECRETO=si\n`);

    run('backup.sh', [join(root, 'backups')]);
    const [day] = readdirSync(join(root, 'backups'));
    const files = readdirSync(join(root, 'backups', day)).sort();
    const everything = files.map((f) => readFileSync(join(root, 'backups', day, f), 'latin1')).join('');
    rmSync(join(dir, '.env'));
    run('restore.sh', [join(root, 'backups', day), '--identity', key, '--yes']);

    expect(files).toEqual(['env.age', 'files.tar.gz.age', 'manifest', 'ronin.dump.age']);
    expect(everything).not.toMatch(/LA-BASE|LOS-ARCHIVOS|SECRETO/);
    expect(readFileSync(join(root, 'out', 'base'), 'utf8')).toMatch(/^begin; drop schema public cascade;.*\nLA-BASEcommit;\n$/);
    expect(readFileSync(join(root, 'docker'), 'utf8')).toMatch(/stop ronin runner\n[^]*pg_restore/);
    expect(readFileSync(join(root, 'out', 'archivos'), 'utf8')).toBe('LOS-ARCHIVOS');
    expect(readFileSync(join(dir, '.env'), 'utf8')).toContain('SECRETO=si');
    rmSync(join(key, '..'), { recursive: true, force: true });
  });

  it("doesn't commit the database, nor touch the files, when the backup can't be read whole", () => {
    const { run } = install('OTRA=1\n');
    const old = join(root, 'viejo');
    mkdirSync(old);
    writeFileSync(join(old, 'ronin.dump'), 'LA-BASE');
    writeFileSync(join(old, 'files.tar.gz'), 'LOS-ARCHIVOS');

    const restore = () => run('restore.sh', [old, '--yes'], { BROKEN: '1' });

    expect(restore).toThrow(/Quedó como estaba/);
    expect(readFileSync(join(root, 'out', 'base'), 'utf8')).not.toContain('commit');
    expect(readdirSync(join(root, 'out'))).toEqual(['base']);
  });

  it('refuses to back up without a key to encrypt for', () => {
    const { run } = install('OTRA=1\n');

    expect(() => run('backup.sh', [join(root, 'backups')])).toThrow(/BACKUP_AGE_RECIPIENTS/);
  });

  it('refuses to restore with a key the backup was not encrypted for, before replacing anything', () => {
    const key = join(mkdtempSync(join(tmpdir(), 'ronin-key-')), 'key.txt');
    const other = join(key, '..', 'other.txt');
    execFileSync('age-keygen', ['-o', key], { stdio: 'pipe' });
    execFileSync('age-keygen', ['-o', other], { stdio: 'pipe' });
    const recipient = execFileSync('age-keygen', ['-y', key], { encoding: 'utf8' }).trim();
    const { run } = install(`BACKUP_AGE_RECIPIENTS=${recipient}\n`);
    run('backup.sh', [join(root, 'backups')]);
    const [day] = readdirSync(join(root, 'backups'));

    expect(() => run('restore.sh', [join(root, 'backups', day), '--identity', other, '--yes'])).toThrow(/no se puede abrir/);
    expect(readdirSync(join(root, 'out'))).toEqual([]);
    rmSync(join(key, '..'), { recursive: true, force: true });
  });
});
