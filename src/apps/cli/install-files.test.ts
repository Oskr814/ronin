import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// An installation without the repository (#1381): scripts/install.sh takes
// the compose files and the scripts out of the image, and a change of version
// brings that version's. Against a docker that only knows two images: LATEST,
// with its files in $FILES, and OLD, from before they were in the image.
const ROOT = join(import.meta.dirname, '..', '..', '..');
const LATEST = 'v2026.12.26-1';
const NEXT = 'v2026.12.27-1';
const OLD = 'v2026.12.24-1';

const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$OUT"
case "$*" in
  *"config ronin"*) printf 'services:\\n  ronin:\\n    environment:\\n'; sed -nE 's/^([A-Z_]+)=(.*)/      \\1: \\2/p' .env ;;
  "image inspect --format"*) echo ghcr.io/oskr814/ronin@sha256:abc ;;
  "image inspect"*) exit 1 ;;
  "run "*"--entrypoint tar"*${OLD}*) exit 2 ;;
  "run "*"--entrypoint tar"*) tar -C "$FILES" -cf - . ;;
  "run "*"--entrypoint sh"*${OLD}*) ;;
  "run "*"--entrypoint sh"*) [ -z "$CUT" ] || { echo roto; exit 1; }; tar -C "$FILES" -cf - . ;;
  *"to_regclass"*) echo f ;;
  *"logs --no-log-prefix"*) echo 'http://ronin.localhost:3940/api/auth/local?code=abc' ;;
esac
`;
const FAKE_CURL = `#!/usr/bin/env bash
printf 'https://github.com/Oskr814/ronin/releases/tag/${LATEST}'
`;

let root: string;
let files: string;
let dir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ronin-install-'));
  files = join(root, 'files');
  dir = join(root, 'casa', 'ronin');
  mkdirSync(join(root, 'bin'));
  mkdirSync(join(files, 'scripts'), { recursive: true });
  for (const [name, text] of Object.entries({ docker: FAKE_DOCKER, curl: FAKE_CURL, gh: '#!/usr/bin/env bash\nexit 1\n' })) {
    writeFileSync(join(root, 'bin', name), text);
    chmodSync(join(root, 'bin', name), 0o755);
  }
  for (const file of ['compose.yml', 'compose.local.yml', 'compose.runner.yml', 'LICENSE']) cpSync(join(ROOT, file), join(files, file));
  for (const script of ['image.sh', 'env-check.sh', 'init.sh', 'local.sh', 'deploy.sh', 'runner.sh'])
    cpSync(join(ROOT, 'scripts', script), join(files, 'scripts', script));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(script: string, args: string[], extra: Record<string, string> = {}) {
  const log = join(root, 'docker');
  writeFileSync(log, '');
  const env = { HOME: root, PATH: `${join(root, 'bin')}:${process.env.PATH}`, OUT: log, FILES: files, RONIN_OWNER_LOGIN: 'persona', ...extra };
  const done = spawnSync('bash', [script, ...args], { env, encoding: 'utf8', cwd: root });

  return { code: done.status, err: done.stderr, out: done.stdout, docker: readFileSync(log, 'utf8') };
}

const install = (args: string[] = [dir]) => run(join(ROOT, 'scripts', 'install.sh'), args);
const version = () => readFileSync(join(dir, 'VERSION'), 'utf8').trim();

// The files the next version brings, told apart by a line of their own.
function nextFiles() {
  for (const file of ['compose.local.yml', 'scripts/local.sh', 'scripts/deploy.sh'])
    writeFileSync(join(files, file), `${readFileSync(join(files, file), 'utf8')}\n# la siguiente\n`);
  writeFileSync(join(files, 'scripts', 'nuevo.sh'), '#!/usr/bin/env bash\n');
}

describe('scripts/install.sh', () => {
  it('leaves the files of the last version in the folder, and says what is next', () => {
    const done = install();

    expect(done.err).toBe('');
    expect(done.code).toBe(0);
    expect(version()).toBe(LATEST);
    expect(readdirSync(dir).sort()).toEqual(['LICENSE', 'VERSION', 'compose.local.yml', 'compose.runner.yml', 'compose.yml', 'scripts']);
    expect(readdirSync(join(root, 'casa'))).toEqual(['ronin']);
    expect(done.out).toContain(`${dir}/scripts/local.sh`);
  });

  it("doesn't touch a folder that has something", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.env'), 'SECRETO=1\n');

    const done = install();

    expect(done.code).toBe(1);
    expect(done.err).toContain('ya existe');
    expect(readdirSync(dir)).toEqual(['.env']);
  });

  it.each([
    [['--version', OLD], 'más nueva'],
    [['--version', 'main'], 'no es una versión'],
  ])('leaves nothing behind with %j', (args, says) => {
    const done = install([...args, dir]);

    expect(done.code).toBe(1);
    expect(done.err).toContain(says);
    expect(existsSync(dir)).toBe(false);
  });
});

describe('the image scripts/install.sh downloads', () => {
  it('leaves nothing behind when its signature is not the published one', () => {
    writeFileSync(join(root, 'bin', 'gh'), '#!/usr/bin/env bash\n[ "$2" != verify ]\n');

    const done = install();

    expect(done.code).toBe(1);
    expect(done.err).toContain('Se descartó');
    expect(done.docker).toContain(`image rm ghcr.io/oskr814/ronin:${LATEST}`);
    expect(existsSync(dir)).toBe(false);
  });

  it('is checked the same way as by the rest of the scripts', () => {
    const verify = (file: string) =>
      readFileSync(join(ROOT, 'scripts', file), 'utf8')
        .match(/gh attestation verify[^>]*/)![0]
        .replaceAll('$1', '$2')
        .replaceAll('${1/', '${2/');

    expect(verify('install.sh')).toBe(verify('image.sh'));
  });
});

describe('an installation without the repository', () => {
  it.each([
    ['local.sh', [], '.env.personal'],
    ['init.sh', ['--yes'], '.env'],
    ['runner.sh', ['join', 'https://ronin.example.com', 'RNR-1'], '.env.runner'],
  ])('%s starts on the version it was installed with, without asking which is the last', (script, args, envFile) => {
    install(['--version', NEXT, dir]);

    const done = run(join(dir, 'scripts', script), args);

    expect(done.code).toBe(0);
    expect(readFileSync(join(dir, envFile), 'utf8')).toContain(`RONIN_VERSION=${NEXT}\n`);
    expect(done.docker).not.toMatch(/\bbuild\b/);
  });

  it('goes to another version with its files, and its new scripts finish the job', () => {
    install();
    run(join(dir, 'scripts', 'local.sh'), []);
    writeFileSync(join(dir, 'compose.override.yml'), 'services: {}\n');
    nextFiles();

    const done = run(join(dir, 'scripts', 'local.sh'), ['update', NEXT]);

    expect(done.code).toBe(0);
    expect(version()).toBe(NEXT);
    expect(readFileSync(join(dir, 'compose.local.yml'), 'utf8')).toContain('# la siguiente');
    expect(readFileSync(join(dir, 'scripts', 'local.sh'), 'utf8')).toContain('# la siguiente');
    expect(existsSync(join(dir, 'scripts', 'nuevo.sh'))).toBe(true);
    expect(existsSync(join(dir, 'compose.override.yml'))).toBe(true);
    expect(readdirSync(dir).filter((name) => name.startsWith('.ronin'))).toEqual([]);
    expect(done.docker.match(/ up -d$/gm)).toHaveLength(1);
  });

  it('deploys only what it was asked to with the new scripts', () => {
    install();
    run(join(dir, 'scripts', 'init.sh'), ['--yes']);
    // What init would have asked for (scripts/env-check.sh).
    for (const key of ['RONIN_CONNECTIONS_KEY', 'DATABASE_URL', 'RUNNER_ID', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO', 'WEBHOOK_SECRET'])
      appendFileSync(join(dir, '.env'), `${key}=x\n`);
    nextFiles();

    const done = run(join(dir, 'scripts', 'deploy.sh'), ['api', '--version', NEXT]);

    expect(version()).toBe(NEXT);
    expect(done.docker.match(/up -d --no-deps ronin$/gm)).toHaveLength(1);
    expect(done.docker).not.toContain('--no-deps runner');
  });

  it('keeps its files, and what runs, when the new ones come out broken', () => {
    install();
    run(join(dir, 'scripts', 'local.sh'), []);
    nextFiles();

    const done = run(join(dir, 'scripts', 'local.sh'), ['update', NEXT], { CUT: '1' });

    expect(done.code).toBe(1);
    expect(done.err).toContain('no se pudieron sacar los archivos');
    expect(version()).toBe(LATEST);
    expect(readFileSync(join(dir, 'compose.local.yml'), 'utf8')).not.toContain('# la siguiente');
    expect(done.docker).not.toMatch(/ up -d$/m);
  });

  it('goes back to a version from before the image had the files, with the ones it has', () => {
    install();
    run(join(dir, 'scripts', 'local.sh'), []);

    const done = run(join(dir, 'scripts', 'local.sh'), ['update', OLD]);

    expect(done.code).toBe(0);
    expect(version()).toBe(LATEST);
    expect(readFileSync(join(dir, '.env.personal'), 'utf8')).toContain(`RONIN_VERSION=${OLD}\n`);
  });

  it("says it can't build its own image", () => {
    install();
    run(join(dir, 'scripts', 'local.sh'), []);

    const done = run(join(dir, 'scripts', 'local.sh'), ['up', '--build']);

    expect(done.code).toBe(1);
    expect(done.err).toContain('Hace falta una copia del repositorio');
    expect(readFileSync(join(dir, '.env.personal'), 'utf8')).toContain(`RONIN_VERSION=${LATEST}\n`);
  });
});
