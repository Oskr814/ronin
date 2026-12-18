import { describe, it, expect, vi } from 'vitest';
import type { Access } from '@domains/access/types.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The runs, the locks and the quotas are in the database (#831).
useTestDb(['runs', 'locks', 'lock_waits', 'quotas', 'repo_state']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'acme/tienda', productRepoPath: '/x' }] }));
const RUN = {
  runId: 'r1',
  repo: 'acme/tienda',
  taskType: 'update-changelog',
  label: 'v1.2 (notas)',
  account: 'a',
  worktree: '/w',
  startedAt: new Date().toISOString(),
  state: 'ok',
  steps: 1,
};
vi.mock('@domains/access/visible.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/visible.js')>()),
  visibleRuns: async () => [RUN],
}));
vi.mock('../../../src/apps/api/dashboard/items/github.js', () => ({ repoGithub: async () => ({ prs: [], issues: [] }), forgetGithub: () => {} }));
// The item and its PR's files, as GitHub would have them.
const ref = { kind: 'issue', number: 12 };
vi.mock('../../../src/apps/api/dashboard/items/service/context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/apps/api/dashboard/items/service/context.js')>()),
  itemContext: async () => ({ entry: { productRepo: 'acme/tienda', productRepoPath: '/x' }, ref, gh: null, detail: {} }),
  filesContext: async () => ({ entry: { productRepo: 'acme/tienda', productRepoPath: '/x' }, prNumber: 13, files: { files: [] } }),
}));
const dropped = vi.fn(async (_n: number) => {});
vi.mock('@domains/portal/close-note.js', () => ({ requestBehind: async () => null, noteClosing: async () => 7, dropCloseNote: (n: number) => dropped(n) }));
vi.mock('../../../src/apps/api/dashboard/items/new-issue.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/apps/api/dashboard/items/new-issue.js')>()),
  repoApps: async () => [],
}));
vi.mock('../../../src/apps/api/dashboard/items/actions.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/apps/api/dashboard/items/actions.js')>();
  return {
    ...original,
    runAction: async () => {
      throw new original.ActionError('Ese issue ya está cerrado.');
    },
  };
});
// The repo's code integration (#970): one that no longer takes the person's account.
vi.mock('@platform/integrations/registry/code-of.js', async () => {
  const { FakeCode } = await import('@platform/integrations/fakes/code.js');
  const { IntegrationError } = await import('@platform/integrations/contract/errors.js');
  const fake = new FakeCode();
  fake.failures.failNext(
    'viewedFiles',
    new IntegrationError('unauthorized', 'Ya no se acepta tu cuenta conectada. Conéctala de nuevo en Ajustes → Perfil → Mis cuentas.'),
  );
  return {
    codeOf: async (repo: string) => ({
      connectionId: fake.connectionId,
      integration: 'fake',
      site: '',
      code: fake,
      project: { repo },
      change: (n: number) => fake.changeRef({ repo }, n),
    }),
    personIdentity: async () => ({ id: 'u-oskr', login: 'oskr814' }),
  };
});

const { dashboardApp } = await import('@apps/api/routes.js');

const ACCESS: Access = {
  admin: false,
  repos: [{ repo: 'acme/tienda', role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } }],
};
const call = (path: string, init: RequestInit = {}) =>
  dashboardApp.request(path, init, { session: { login: 'oskr814', token: 't' }, access: ACCESS, incoming: {} as never, outgoing: {} as never });

describe("the dashboard's items, in Hono", () => {
  it('finds an item that is only a run, by its id with colons and spaces', async () => {
    const id = 'acme/tienda:update-changelog:v1.2 (notas)';
    expect(await (await call(`/api/items/${encodeURIComponent(id)}`)).json()).toEqual({ id, runs: [RUN], commands: [] });
    expect((await call(`/api/items/${encodeURIComponent('acme/tienda:otra:cosa')}`)).status).toBe(404);
  });

  it("answers an action that doesn't fit with a 409, and takes back the reason kept for the portal", async () => {
    const res = await call(`/api/items/${encodeURIComponent('acme/tienda#12')}/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'close-issue', text: 'Ya no hace falta' }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Ese issue ya está cerrado.' });
    expect(dropped).toHaveBeenCalledWith(7);
    const bad = await call(`/api/items/${encodeURIComponent('acme/tienda#12')}/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'x' }),
    });
    expect(await bad.json()).toEqual({ error: 'falta la acción' });
  });

  it('asks to connect the account again when its integration no longer takes it, without ending the session', async () => {
    const res = await call(`/api/items/${encodeURIComponent('acme/tienda#12')}/files/mine`);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/Mis cuentas/);
  });
});
