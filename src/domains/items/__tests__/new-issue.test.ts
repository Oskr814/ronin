import { describe, expect, it, vi, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const createIssue = vi.fn();
const commentOnIssue = vi.fn();
vi.mock('@platform/github/github-as-user.js', () => ({
  createIssue: (...args: unknown[]) => createIssue(...args),
  commentOnIssue: (...args: unknown[]) => commentOnIssue(...args),
}));

const { commandComment, createFromDashboard, NewIssueError, parseNewIssue, repoAppPaths } = await import('../new-issue.js');

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const SESSION = { login: 'Oskr814', token: 'gho_x' };

beforeEach(() => {
  createIssue.mockReset().mockResolvedValue({ number: 950, url: 'https://github.com/acme/product/issues/950' });
  commentOnIssue.mockReset().mockResolvedValue({ id: 1, url: 'c' });
});

describe('parseNewIssue', () => {
  it('keeps a title and a body, and what to do after', () => {
    expect(parseNewIssue({ title: '  Exportar a Excel ', body: 'Detalle\n', after: 'assign' }, [])).toEqual({
      title: 'Exportar a Excel',
      body: 'Detalle',
      after: 'assign',
    });
    expect(parseNewIssue({ title: 'x' }, [])).toEqual({ title: 'x', body: '', after: 'none' });
  });

  it('needs a title, a known next step and, for /spike or /spec, one of the apps', () => {
    expect(() => parseNewIssue({ title: ' ' }, [])).toThrow(NewIssueError);
    expect(() => parseNewIssue({ title: 'x', after: 'merge' }, [])).toThrow('No sé qué hacer');
    expect(() => parseNewIssue({ title: 'x', after: 'spike', app: 'otra' }, ['backoffice'])).toThrow('backoffice');
    expect(() => parseNewIssue({ title: 'x', after: 'spec' }, [])).toThrow('no hay aplicaciones');
    expect(parseNewIssue({ title: 'x', after: 'spike', app: 'backoffice', instruction: ' mirá\n el checkout ' }, ['backoffice'])).toMatchObject({
      app: 'backoffice',
      instruction: 'mirá el checkout',
    });
  });
});

describe('parseNewIssue in personal mode (#503)', () => {
  it('refuses a /spike or a /spec, which ronin would never read in a comment', () => {
    const spike = () => parseNewIssue({ title: 'x', after: 'spike', app: 'backoffice' }, ['backoffice'], { personal: true });
    const spec = () => parseNewIssue({ title: 'x', after: 'spec', app: 'backoffice' }, ['backoffice'], { personal: true });

    expect(spike).toThrow('Acciones');
    expect(spec).toThrow(NewIssueError);
  });
});

describe('parseNewIssue with Linear', () => {
  const planning = { projects: [{ id: 'p1', name: 'Catálogos' }], cycles: [{ id: 'c17', number: 17, startsAt: '', endsAt: '', current: true }], people: [] };

  it("keeps a project and a cycle of the repo's planning, and refuses others", () => {
    expect(parseNewIssue({ title: 'x', projectId: 'p1', cycleId: 'c17' }, [], { planning })).toMatchObject({ projectId: 'p1', cycleId: 'c17' });
    expect(() => parseNewIssue({ title: 'x', projectId: 'otro' }, [], { planning })).toThrow('proyecto');
    expect(() => parseNewIssue({ title: 'x', cycleId: 'c1' }, [], { planning })).toThrow('ciclo');
    expect(() => parseNewIssue({ title: 'x', projectId: 'p1' }, [])).toThrow('proyecto');
  });
});

describe('parseNewIssue with the issues in another tracker', () => {
  it('refuses a /spike, which a work of the tracker has no way to take, and keeps a /spec', () => {
    const spike = () => parseNewIssue({ title: 'x', after: 'spike', app: 'backoffice' }, ['backoffice'], { tracker: true });

    const spec = parseNewIssue({ title: 'x', after: 'spec', app: 'backoffice' }, ['backoffice'], { tracker: true });

    expect(spike).toThrow('/spike');
    expect(spec).toMatchObject({ after: 'spec', app: 'backoffice' });
  });
});

describe('createFromDashboard', () => {
  it('creates it as the person, assigned to ronin when asked', async () => {
    const done = await createFromDashboard(ENTRY, SESSION, { title: 't', body: 'b', after: 'assign' }, 'ronin-agent');
    expect(createIssue).toHaveBeenCalledWith('gho_x', 'acme/product', { title: 't', body: 'b', assignees: ['ronin-agent'] });
    expect(commentOnIssue).not.toHaveBeenCalled();
    expect(done).toEqual({ id: 'acme/product#950', number: 950, url: 'https://github.com/acme/product/issues/950' });
  });

  it('delegates it instead of assigning it, when given how (personal mode, #503)', async () => {
    const delegate = vi.fn(async () => {});

    await createFromDashboard(ENTRY, SESSION, { title: 't', body: 'b', after: 'assign' }, 'Oskr814', delegate);

    expect(createIssue).toHaveBeenCalledWith('gho_x', 'acme/product', { title: 't', body: 'b' });
    expect(delegate).toHaveBeenCalledWith(950);
  });

  it('asks for a /spike with a comment as the person, and leaves a spec to the dashboard (#772)', async () => {
    // Arrange
    const spike = { title: 't', body: '', after: 'spike' as const, app: 'backoffice', instruction: 'con permisos' };
    const spec = { ...spike, after: 'spec' as const };

    // Act
    await createFromDashboard(ENTRY, SESSION, spike, 'ronin-agent');
    await createFromDashboard(ENTRY, SESSION, spec, 'ronin-agent');

    // Assert
    expect(createIssue).toHaveBeenCalledWith('gho_x', 'acme/product', { title: 't', body: '' });
    expect(commentOnIssue).toHaveBeenCalledTimes(1);
    expect(commentOnIssue).toHaveBeenCalledWith('gho_x', 'acme/product', 950, '@ronin-agent /spike backoffice con permisos');
    expect(commandComment('ronin-agent', { ...spike, instruction: undefined })).toBe('@ronin-agent /spike backoffice');
  });
});

describe('repoAppPaths', () => {
  const manifest = (apps: string[]) =>
    JSON.stringify({
      apps: Object.fromEntries(
        apps.map((a) => [
          a,
          {
            path: `apps/${a}`,
            steps: [{ run: 'true' }],
            baseUrl: 'http://127.0.0.1:1',
            users: [{ role: 'admin', username: 'admin', password: 'x' }],
            login: [{ goto: '/' }],
          },
        ]),
      ),
    });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' });

  it("reads the base branch's manifest, not the checkout's, and the checkout's when the base has none", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ronin-apps-'));
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'ronin.app.json'), manifest(['backoffice', 'tienda']));
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'base');
    git(dir, 'checkout', '-qb', 'vieja');
    writeFileSync(join(dir, 'ronin.app.json'), manifest(['backoffice']));
    expect(await repoAppPaths({ ...ENTRY, productRepoPath: dir, worktreeBaseRef: 'main' })).toEqual({ backoffice: 'apps/backoffice', tienda: 'apps/tienda' });
    expect(await repoAppPaths({ ...ENTRY, productRepoPath: dir, worktreeBaseRef: 'no-existe' })).toEqual({ backoffice: 'apps/backoffice' });
    expect(await repoAppPaths({ ...ENTRY, productRepoPath: join(dir, 'nada') })).toEqual({});
  });
});
