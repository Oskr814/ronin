import { beforeEach, describe, expect, it, vi } from 'vitest';

// A PR's findings (#1149): read placed on the head, resolved and opened again.
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
const FILES = [{ path: 'src/cart.ts', status: 'modified', additions: 1, deletions: 0, patch: '' }];
const files = vi.hoisted(() => ({ headSha: 'bbb222', error: undefined as string | undefined }));
vi.mock('../service.js', () => ({
  filesContext: async () => ({ entry: { productRepo: 'northwind/shoppingcart' }, prNumber: 27, files: { ...files, files: FILES } }),
}));
const ID = '0b6c4c1e-1c2a-4d7e-9f00-123456789abc';
const FOUND = { id: ID, path: 'src/cart.ts', kind: 'bug', status: 'open' };
const store = vi.hoisted(() => ({
  getFinding: vi.fn(),
  listFindings: vi.fn(),
  reanchor: vi.fn(async () => 0),
  resolveFinding: vi.fn(),
  reopenFinding: vi.fn(),
}));
vi.mock('@domains/review/findings/store.js', () => store);
const ANSWER = { conversation: 'c1', n: 2, ids: [ID] };
vi.mock('@domains/review/findings/answers.js', () => ({ answersOf: vi.fn(async () => [ANSWER]) }));

const { findingsRoutes } = await import('../routes/findings.js');

const ADMIN = { session: { login: 'persona', token: 't' }, access: { admin: true, repos: [] }, incoming: {} as never, outgoing: {} as never };
const READER = {
  ...ADMIN,
  access: {
    admin: false,
    repos: [{ repo: 'northwind/shoppingcart', role: 'lectura', perms: { notas: false, aprobar: false, acciones: false, desplegar: false } }],
  },
};
const at = (path: string) => `/${encodeURIComponent('northwind/shoppingcart#27')}${path}`;
const post = (path: string, env: object = ADMIN) =>
  findingsRoutes().request(at(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, env);

beforeEach(() => {
  vi.clearAllMocks();
  files.error = undefined;
  store.getFinding.mockResolvedValue(FOUND);
  store.listFindings.mockResolvedValue([FOUND]);
  store.resolveFinding.mockResolvedValue({ ...FOUND, status: 'resolved' });
  store.reopenFinding.mockResolvedValue(null);
});

describe("a PR's findings from the tablero", () => {
  it('places them on the head before reading them', async () => {
    const res = await findingsRoutes().request(at('/files/findings'), { method: 'GET' }, ADMIN);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ headSha: 'bbb222', findings: [FOUND], answers: [ANSWER] });
    expect(store.reanchor).toHaveBeenCalledWith({}, { repo: 'northwind/shoppingcart', pr: 27, headSha: 'bbb222', files: FILES });
  });

  it('doesn’t move them on a diff GitHub didn’t give', async () => {
    files.error = 'GitHub no respondió';

    const res = await findingsRoutes().request(at('/files/findings'), { method: 'GET' }, ADMIN);

    expect(res.status).toBe(200);
    expect(store.reanchor).not.toHaveBeenCalled();
  });

  it('resolves one of the PR, by who asks', async () => {
    const res = await post(`/files/findings/${ID}/resolve`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ finding: { ...FOUND, status: 'resolved' } });
    expect(store.resolveFinding).toHaveBeenCalledWith({}, { repo: 'northwind/shoppingcart', pr: 27, id: ID, by: 'persona' });
  });

  it('refuses one of another PR, one that isn’t resolved, and who can’t act', async () => {
    store.getFinding.mockResolvedValueOnce(null);

    const other = await post(`/files/findings/${ID}/resolve`);
    const notResolved = await post(`/files/findings/${ID}/reopen`);
    const badId = await post('/files/findings/1/resolve');
    const reader = await post(`/files/findings/${ID}/resolve`, READER);

    expect([other.status, notResolved.status, badId.status, reader.status]).toEqual([404, 409, 404, 403]);
  });
});
