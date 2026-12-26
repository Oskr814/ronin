import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// Which image the installation's scripts start (#1381, scripts/image.sh),
// against a docker, a curl and a gh that only echo: what's downloaded, what's
// built, and what's left in the .env.
const ROOT = join(import.meta.dirname, '..', '..', '..');
const LATEST = 'v2026.12.24-1';

// The database has 0001 and 0002; a version's image knows what KNOWN says.
// Its .env has what it takes to be deployed (env-check-script.test.ts).
const NEEDED = ['RONIN_CONNECTIONS_KEY', 'DATABASE_URL', 'RUNNER_ID', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO', 'WEBHOOK_SECRET'];
const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$OUT/docker"
case "$*" in
  *"config ronin"*) printf 'services:\\n  ronin:\\n    environment:\\n${NEEDED.map((key) => `      ${key}: x\\n`).join('')}' ;;
  "image inspect --format"*) echo ghcr.io/oskr814/ronin@sha256:abc ;;
  "image inspect"*) exit 1 ;;
  "pull"*) [ -z "$NO_PULL" ] ;;
  *"to_regclass"*) echo t ;;
  *"select name from kysely_migration"*) printf '0001_a\\n0002_b\\n' ;;
  "run --rm --entrypoint node"*) printf "$KNOWN" ;;
  *"logs --no-log-prefix"*) echo 'http://ronin.localhost:3940/api/auth/local?code=abc' ;;
esac
`;
const FAKE_CURL = `#!/usr/bin/env bash
[ -z "$NO_NET" ] || exit 6
printf 'https://github.com/Oskr814/ronin/releases/tag/${LATEST}'
`;

let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));

function install(envFile: string, env: string | null) {
  root = mkdtempSync(join(tmpdir(), 'ronin-image-'));
  for (const dir of ['scripts', 'bin', 'out']) mkdirSync(join(root, dir));
  for (const script of ['image.sh', 'env-check.sh', 'init.sh', 'local.sh', 'deploy.sh', 'runner.sh'])
    copyFileSync(join(ROOT, 'scripts', script), join(root, 'scripts', script));
  for (const [name, text] of Object.entries({ docker: FAKE_DOCKER, curl: FAKE_CURL, gh: '#!/usr/bin/env bash\necho persona\n' })) {
    writeFileSync(join(root, 'bin', name), text);
    chmodSync(join(root, 'bin', name), 0o755);
  }
  // A copy of the repository: it can build.
  writeFileSync(join(root, 'Dockerfile'), '');
  if (env !== null) writeFileSync(join(root, envFile), env);

  return (script: string, args: string[], extra: Record<string, string> = {}) => {
    writeFileSync(join(root, 'out', 'docker'), '');
    const done = spawnSync('bash', [join(root, 'scripts', script), ...args], {
      env: { HOME: root, PATH: `${join(root, 'bin')}:${process.env.PATH}`, OUT: join(root, 'out'), KNOWN: '0001_a\\n0002_b\\n0003_c\\n', ...extra },
      encoding: 'utf8',
    });

    return {
      code: done.status,
      err: done.stderr,
      out: done.stdout,
      docker: readFileSync(join(root, 'out', 'docker'), 'utf8'),
      env: () => readFileSync(join(root, envFile), 'utf8'),
    };
  };
}

// gh with `attestation` and a session, which finds the signature or doesn't.
const FAKE_GH = `#!/usr/bin/env bash
echo "gh $*" >> "$OUT/docker"
case "$*" in
  "attestation verify"*) [ -z "$FORGED" ] ;;
  "attestation --help") [ -z "$OLD_GH" ] ;;
  *) echo persona ;;
esac
`;

describe('where a downloaded image comes from', () => {
  const version = () => {
    const run = install('.env.personal', null);
    writeFileSync(join(root, 'bin', 'gh'), FAKE_GH);

    return run;
  };

  it('is checked by its digest against the workflow and the tag that publish it', () => {
    const run = version();

    const done = run('local.sh', []);

    expect(done.code).toBe(0);
    expect(done.docker).toContain('gh attestation verify oci://ghcr.io/oskr814/ronin@sha256:abc --repo Oskr814/ronin --cert-identity-regex ');
    expect(done.docker).toContain(`--source-ref refs/tags/${LATEST}`);
  });

  it.each(['image.sh', 'install.sh'])('is signed by the same account however its name is written, and by nobody else (%s)', (script) => {
    const text = readFileSync(join(ROOT, 'scripts', script), 'utf8');
    const quoted = /--cert-identity-regex ("[^\n]*") \\\n/.exec(text)![1]!;
    const signer = (owner: string, workflow = 'publish.yml', tag = LATEST) =>
      `https://github.com/${owner}/ronin/.github/workflows/${workflow}@refs/tags/${tag}`;

    const regex = new RegExp(execFileSync('bash', ['-c', `printf %s ${quoted}`, 'bash', LATEST, LATEST], { encoding: 'utf8' }));

    expect(signer('Oskr814')).toMatch(regex);
    expect(signer('oskr814')).toMatch(regex);
    expect(signer('northwind')).not.toMatch(regex);
    expect(signer('oskr814', 'ci.yml')).not.toMatch(regex);
    expect(signer('oskr814', 'publish.yml', `${LATEST}0`)).not.toMatch(regex);
    expect(signer('oskr814', 'publish.yml', LATEST.replaceAll('.', 'x'))).not.toMatch(regex);
  });

  it('is thrown away when it is not the published one, and nothing starts', () => {
    const run = version();

    const done = run('local.sh', [], { FORGED: '1' });

    expect(done.code).toBe(1);
    expect(done.err).toContain('Se descartó');
    expect(done.docker).toContain(`image rm ghcr.io/oskr814/ronin:${LATEST}`);
    expect(done.docker).not.toContain(' up -d');
  });

  it('is said not to be checked with a gh that cannot', () => {
    const run = version();

    const done = run('local.sh', [], { OLD_GH: '1' });

    expect(done.code).toBe(0);
    expect(done.out).toContain('sin comprobar');
  });
});

describe('a new installation', () => {
  it.each([
    ['local.sh', '.env.personal', []],
    ['init.sh', '.env', ['--yes']],
    ['runner.sh', '.env.runner', ['join', 'https://ronin.example.com', 'RNR-1']],
  ])('%s downloads the last version published and keeps it in %s', (script, envFile, args) => {
    const run = install(envFile, null);

    const done = run(script, args);

    expect(done.err).toBe('');
    expect(done.code).toBe(0);
    expect(done.docker).toContain(`pull ghcr.io/oskr814/ronin:${LATEST}`);
    expect(done.docker).not.toMatch(/\bbuild\b/);
    expect(done.env()).toContain(`RONIN_VERSION=${LATEST}\n`);
    expect(statSync(join(root, envFile)).mode & 0o777).toBe(0o600);
  });

  it('builds its own with --build, without passing the flag on', () => {
    const run = install('.env', null);

    const done = run('init.sh', ['--build', '--yes']);

    expect(done.docker).toContain('compose build ronin');
    expect(done.docker).toContain('init --steps env,repos --yes');
    expect(done.docker).not.toContain('pull');
  });

  it('left halfway, without network, starts on a version the next time', () => {
    const run = install('.env.personal', null);

    const offline = run('local.sh', [], { NO_NET: '1' });
    const again = run('local.sh', []);

    expect(offline.code).toBe(1);
    expect(offline.err).toContain('no se pudo ver cuál es la última versión');
    expect(again.docker).not.toMatch(/\bbuild\b/);
    expect(again.env()).toContain(`RONIN_VERSION=${LATEST}`);
  });
});

describe('an installation that builds its own', () => {
  const ENV = 'RONIN_PG_PASSWORD=x\nRONIN_IMAGE_TAG=2026-12-24d\n';

  it('keeps building it', () => {
    const run = install('.env', ENV);

    const done = run('deploy.sh', []);

    expect(done.docker).toBe('compose build ronin\ncompose config ronin\ncompose up -d --no-deps ronin\ncompose up -d --no-deps runner\n');
    expect(done.env()).toBe(ENV);
  });

  it('goes to a published version, and back', () => {
    const run = install('.env', ENV);

    const there = run('deploy.sh', ['--version', 'latest']);
    const thereEnv = there.env();
    const back = run('deploy.sh', ['--build']);

    expect(there.code).toBe(0);
    expect(there.docker).not.toMatch(/\bbuild\b/);
    expect(thereEnv).toBe(`${ENV}RONIN_VERSION=${LATEST}\n`);
    expect(back.docker).toContain('compose build ronin');
    expect(back.env()).toBe(ENV);
  });
});

describe('changing the version', () => {
  const ENV = 'RONIN_PG_PASSWORD=x\nRONIN_VERSION=v2026.12.20-1\nOTRA=1\n';

  it.each([
    ['its database is newer', LATEST, { KNOWN: '0001_a\\n' }, 'la base es de un ronin más nuevo'],
    ["it can't be downloaded", LATEST, { NO_PULL: '1' }, 'no se pudo descargar'],
    ["it isn't one", 'main', {}, 'no es una versión'],
  ])('leaves what runs as it is when %s', (_why, version, extra, says) => {
    const run = install('.env', ENV);

    const done = run('deploy.sh', ['--version', version], extra as Record<string, string>);

    expect(done.code).toBe(1);
    expect(done.err).toContain(says);
    expect(done.docker).not.toContain('--no-deps');
    expect(done.env()).toBe(ENV);
  });

  it('writes the new one in its place', () => {
    const run = install('.env', ENV);

    const done = run('deploy.sh', ['api', '--version', LATEST]);

    expect(done.env()).toBe(`RONIN_PG_PASSWORD=x\nRONIN_VERSION=${LATEST}\nOTRA=1\n`);
    expect(done.docker).toContain('up -d --no-deps ronin');
    expect(done.docker).not.toContain('--no-deps runner');
  });

  it('starting again stays on its version, and says there is a newer one', () => {
    const run = install('.env', ENV);

    const done = run('deploy.sh', []);

    expect(done.docker).toContain('pull ghcr.io/oskr814/ronin:v2026.12.20-1');
    expect(done.out).toContain(`corre la versión v2026.12.20-1. La última publicada es ${LATEST}.`);
    expect(done.env()).toBe(ENV);
  });
});

describe('the compose files', () => {
  const hasCompose = spawnSync('docker', ['compose', 'version']).status === 0;
  const image = (file: string, env: Record<string, string>) =>
    execFileSync('docker', ['compose', '-f', join(ROOT, file), '--env-file', '/dev/null', 'config', '--images'], {
      env: { PATH: process.env.PATH, ...env },
      encoding: 'utf8',
    })
      .split('\n')
      .filter((name) => name.includes('ronin'));

  it.skipIf(!hasCompose).each([
    ['compose.yml', 'local'],
    ['compose.runner.yml', 'runner'],
  ])('%s runs the published version, or the one built here', (file, tag) => {
    const published = image(file, { RONIN_VERSION: LATEST });
    const built = image(file, {});
    const tagged = image(file, { RONIN_IMAGE_TAG: 'otra' });

    expect(new Set(published)).toEqual(new Set([`ghcr.io/oskr814/ronin:${LATEST}`]));
    expect(new Set(built)).toEqual(new Set([`ronin:${tag}`]));
    expect(new Set(tagged)).toEqual(new Set(['ronin:otra']));
  });
});
