import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSession } from '../types.js';

// What a closed session kept (#752), applied to the PR or discarded from
// the dashboard: against a GitHub of its own (a bare repo) and the shared clone.

const pr = { state: 'open', headSha: '', branch: 'feature' };
let repo = '';
vi.mock('@platform/workers/run.js', () => ({ withProductRepo: (_repo: string, fn: () => unknown) => fn() }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepoPath: repo }) }));
vi.mock('@domains/previews/preview/change.js', () => ({ readPreviewChange: async () => pr }));

const { applyKept, discardKept, KeptRefused } = await import('../kept.js');

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'live-kept-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const origin = join(root, 'origin.git');
  repo = join(root, 'repo');
  git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(root, 'clone', '--quiet', origin, repo);
  git(repo, 'config', 'user.name', 'ronin');
  git(repo, 'config', 'user.email', 'ronin@example.test');
  writeFileSync(join(repo, 'app.css'), '.a { color: gray; }\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'Filtro por fecha');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'push', '--quiet', 'origin', 'HEAD:feature');
  writeFileSync(join(repo, 'app.css'), '.a { color: orange; }\n');
  git(repo, 'commit', '--quiet', '-am', 'Cambios sin guardar de la sesión en vivo de ana-dev');
  const sha = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'push', '--quiet', 'origin', 'HEAD:feature-vivo');
  git(repo, 'checkout', '--quiet', '--detach', base);
  pr.headSha = base;
  const session = { repo: 'acme/tienda', prNumber: 42, leftover: { branch: 'feature-vivo', sha, state: 'kept' } } as LiveSession;

  return { git, origin, base, sha, session };
}

describe('what a closed session kept', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('goes to the PR as one commit with the message given, and its branch apart goes', async () => {
    const sha = await applyKept(t.session, 'Botón con el color de marca');

    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(sha);
    expect(t.git(t.origin, 'rev-parse', `${sha}^`)).toBe(t.base);
    expect(t.git(t.origin, 'log', '-1', '--format=%s', 'feature')).toBe('Botón con el color de marca');
    expect(t.git(t.origin, 'show', 'feature:app.css')).toBe('.a { color: orange; }');
    expect(t.git(t.origin, 'branch', '--list', 'feature-vivo')).toBe('');
  });

  it('keeps its own message when none is given', async () => {
    await applyKept(t.session, '  ');

    expect(t.git(t.origin, 'log', '-1', '--format=%s', 'feature')).toBe('Cambios sin guardar de la sesión en vivo de ana-dev');
  });

  it('is refused once the PR has commits it does not start from', async () => {
    pr.headSha = 'f'.repeat(40);

    await expect(applyKept(t.session, 'x')).rejects.toBeInstanceOf(KeptRefused);

    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(t.base);
  });

  it('is thrown away with its branch apart', async () => {
    await discardKept(t.session);

    expect(t.git(t.origin, 'branch', '--list', 'feature-vivo')).toBe('');
    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(t.base);
  });
});
