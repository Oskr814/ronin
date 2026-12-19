import { describe, expect, it, vi, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Created as the person by the issues contract (#970; issue-writes.ts, tested in issue-doc.test.ts).
const createIssue = vi.fn();
const findCreated = vi.fn();
vi.mock('../issue-writes.js', () => ({
  createIssueAs: (...args: unknown[]) => createIssue(...args),
  findCreatedAs: (...args: unknown[]) => findCreated(...args),
}));

// A spike is asked of ronin as a command (#831), not in a comment.
const createCommand = vi.fn();
vi.mock('@platform/commands/store.js', () => ({ createCommand: (...args: unknown[]) => createCommand(...args) }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({ name: 'db' }) }));

const { createFromDashboard, NewIssueError, parseNewIssue } = await import('../new-issue.js');
const { repoAppPaths } = await import('@domains/runtime/manifest.js');

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const SESSION = { login: 'Oskr814', token: 'gho_x' };

beforeEach(() => {
  createIssue.mockReset().mockResolvedValue({ number: 950, url: 'https://github.com/acme/product/issues/950' });
  createCommand.mockReset().mockResolvedValue({ command: { id: 'C1' }, existing: false });
  findCreated.mockReset().mockResolvedValue(null);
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
    expect(() => parseNewIssue({ title: 'x', after: 'spec' }, ['backoffice'])).toThrow('backoffice');
    expect(parseNewIssue({ title: 'x', after: 'spike', app: 'backoffice', instruction: ' mirá\n el checkout ' }, ['backoffice'])).toMatchObject({
      app: 'backoffice',
      instruction: 'mirá el checkout',
    });
  });
});

describe('parseNewIssue in a repo with no manifest yet', () => {
  it('keeps a /spec or a /spike without an app, whatever app it names', () => {
    const unnamed = parseNewIssue({ title: 'x', after: 'spec', instruction: 'por entregas' }, []);
    const named = parseNewIssue({ title: 'x', after: 'spec', app: 'inventada' }, []);
    const spike = parseNewIssue({ title: 'x', after: 'spike', instruction: 'cómo se calcula' }, []);

    expect(unnamed).toEqual({ title: 'x', body: '', after: 'spec', instruction: 'por entregas' });
    expect(named).toEqual({ title: 'x', body: '', after: 'spec' });
    expect(spike).toEqual({ title: 'x', body: '', after: 'spike', instruction: 'cómo se calcula' });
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
  it("keeps one of the tracker's types, and refuses one it doesn't have (#1022)", () => {
    const types = [
      { id: '2', name: 'Historia', default: false },
      { id: '3', name: 'Tarea', default: true },
    ];

    const kept = parseNewIssue({ title: 'x', type: '2' }, [], { types, tracker: true });
    const unknown = () => parseNewIssue({ title: 'x', type: '1' }, [], { types, tracker: true });
    const none = parseNewIssue({ title: 'x' }, [], { types, tracker: true });

    expect(kept).toMatchObject({ type: '2' });
    expect(unknown).toThrow('tipo');
    expect(none.type).toBeUndefined();
  });

  it('refuses a /spike, which a work of the tracker has no way to take, and keeps a /spec', () => {
    const spike = () => parseNewIssue({ title: 'x', after: 'spike', app: 'backoffice' }, ['backoffice'], { tracker: true });

    const spec = parseNewIssue({ title: 'x', after: 'spec', app: 'backoffice' }, ['backoffice'], { tracker: true });

    expect(spike).toThrow('/spike');
    expect(spec).toMatchObject({ after: 'spec', app: 'backoffice' });
  });
});

describe('createFromDashboard', () => {
  it('creates it as the person, and delegates it to ronin when asked (#838)', async () => {
    const delegate = vi.fn(async () => {});

    const done = await createFromDashboard(ENTRY, SESSION, { title: 't', body: 'b', after: 'assign' }, delegate);

    expect(createIssue).toHaveBeenCalledWith('Oskr814', 'acme/product', { title: 't', body: 'b' });
    expect(delegate).toHaveBeenCalledWith(950);
    expect(done).toEqual({ id: 'acme/product#950', number: 950, url: 'https://github.com/acme/product/issues/950' });
  });

  it('takes, on a retry, the same issue made since then instead of making another (#959)', async () => {
    // Arrange
    const since = new Date('2026-12-18T10:00:00Z');
    findCreated.mockResolvedValueOnce({ number: 949, url: 'https://github.com/acme/product/issues/949' });

    // Act
    const first = await createFromDashboard(ENTRY, SESSION, { title: 't', body: 'b', after: 'none' }, async () => {});
    const retried = await createFromDashboard(ENTRY, SESSION, { title: 't', body: 'b', after: 'none' }, async () => {}, undefined, since);

    // Assert
    expect(first.number).toBe(950);
    expect(findCreated).toHaveBeenCalledExactlyOnceWith('Oskr814', 'acme/product', { title: 't', body: 'b' }, since);
    expect(createIssue).toHaveBeenCalledTimes(1);
    expect(retried).toEqual({ id: 'acme/product#949', number: 949, url: 'https://github.com/acme/product/issues/949' });
  });

  it('asks ronin for a spike, and leaves a spec to the dashboard (#772)', async () => {
    // Arrange
    const spike = { title: 't', body: '', after: 'spike' as const, app: 'backoffice', instruction: 'con permisos' };
    const spec = { ...spike, after: 'spec' as const };

    // Act
    const wake = vi.fn(async () => {});
    await createFromDashboard(ENTRY, SESSION, spike, async () => {}, wake);
    await createFromDashboard(ENTRY, SESSION, spec, async () => {}, wake);

    // Assert
    expect(createIssue).toHaveBeenCalledWith('Oskr814', 'acme/product', { title: 't', body: '' });
    expect(createCommand).toHaveBeenCalledTimes(1);
    expect(createCommand).toHaveBeenCalledWith(
      { name: 'db' },
      expect.objectContaining({ repo: 'acme/product', number: 950, kind: 'spike', args: { app: 'backoffice', text: 'con permisos' }, requestedBy: 'Oskr814' }),
    );
    expect(wake).toHaveBeenCalledWith('acme/product', ['issue-950'], ['issue-commands']);
  });
});

describe('createFromDashboard without an app', () => {
  it('asks ronin for the spike with only its instruction', async () => {
    const spike = { title: 't', body: '', after: 'spike' as const, instruction: 'cómo se calcula' };

    await createFromDashboard(ENTRY, SESSION, spike, async () => {});

    expect(createCommand).toHaveBeenCalledWith({ name: 'db' }, expect.objectContaining({ kind: 'spike', args: { text: 'cómo se calcula' } }));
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
