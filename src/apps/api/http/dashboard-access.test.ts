import { describe, it, expect, vi, beforeAll } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry and the repo's state are in the database (#831).
useTestDb(['quotas', 'repo_state']);

// Two repos; the session below sees only shoppingcart (#106). Every
// endpoint must keep contoso out: in lists, it isn't there; asked by
// name, it doesn't exist.
const SC = 'northwind/shoppingcart';
const BM = 'Contoso/contoso';
vi.mock('@platform/config/repos.js', () => ({
  loadRepos: async () => [
    { productRepo: SC, productRepoPath: '/tmp/sc', claudeConfigDir: '/home/x/.claude-northwind' },
    { productRepo: BM, productRepoPath: '/tmp/bm', claudeConfigDir: '/home/x/.claude-contoso' },
  ],
}));
vi.mock('@apps/api/dashboard/items/github.js', () => ({
  repoGithub: async (entry: { productRepo: string }) => ({
    repo: entry.productRepo,
    fetchedAt: '',
    issues: [],
    openIssues: [{ number: 1, title: `issue de ${entry.productRepo}`, url: '', labels: [] }],
    prs: [{ number: 2, title: 'PR', url: '', author: 'a', isDraft: false, headRefName: 'feat/x', baseRefName: 'main', reviewDecision: '', checks: [] }],
    prIssue: {},
    previews: [],
    blocks: {},
  }),
  forgetGithub: vi.fn(),
  expireGithub: vi.fn(),
  updateGithub: vi.fn(),
}));
vi.mock('@apps/api/dashboard/items/linear.js', () => ({ repoLinear: async () => undefined, cycleView: () => null }));
vi.mock('@domains/runtime/manifest.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/runtime/manifest.js')>()),
  repoApps: async () => [],
}));
const warmPrFiles = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@apps/api/dashboard/items/files.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@apps/api/dashboard/items/files.js')>()),
  warmPrFiles: (...args: unknown[]) => warmPrFiles(...args),
  prFiles: async () => ({
    fetchedAt: '',
    prId: 'PR_2',
    author: 'a',
    headSha: 'h',
    baseSha: 'b',
    files: [{ path: 'a.ts', status: 'modified', additions: 1, deletions: 0 }],
    threads: [],
  }),
  fileContent: async () => 'a\n',
}));
vi.mock('@apps/api/dashboard/items/detail.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@apps/api/dashboard/items/detail.js')>()),
  itemDetail: async () => ({ fetchedAt: '' }),
}));

const dir = mkdtempSync(join(tmpdir(), 'ronin-access-'));
const run = (runId: string, repo: string) => ({
  runId,
  repo,
  taskType: 'implement-slice',
  label: 'x',
  account: 'a',
  worktree: '/w',
  startedAt: new Date().toISOString(),
  state: 'ok' as const,
  steps: 1,
  issueNumber: 1,
});
vi.mock('@platform/agents/runs.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/agents/runs.js')>()),
  listRuns: () => [run('r-sc', SC), run('r-bm', BM)],
  readQueue: () => [
    { kind: 'issue', label: '#1', repo: SC, since: '' },
    { kind: 'issue', label: '#2', repo: BM, since: '' },
  ],
  readTickInfo: () => ({ slow: [SC, BM].map((repo) => ({ repo, ticks: 6, p50Ms: 40_000, githubCalls: 30, budget: { ms: 15_000, githubCalls: 20 } })) }),
  slotsInUse: () => ({}),
  runPath: (runId: string) => join(dir, `${runId}.jsonl`),
}));

// With the database (#831), what waits for a slot comes from it.
vi.mock('@platform/locks/locks-db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/locks/locks-db.js')>()),
  waitingDb: async () => [
    { kind: 'issue', label: '#1', repo: SC, since: '' },
    { kind: 'issue', label: '#2', repo: BM, since: '' },
  ],
  slotsInUseDb: async () => ({}),
}));

vi.mock('@platform/claude/claude-usage.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/claude/claude-usage.js')>()),
  listUsage: async () => [{ account: 'northwind' }, { account: 'contoso' }],
}));

const launchMeetingWorker = vi.fn(async (_n: number) => {});
vi.mock('@domains/meetings/launch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/meetings/launch.js')>()),
  launchMeetingWorker: (n: number) => launchMeetingWorker(n),
}));

type Ws = { slug: string; repos: string[] };
const metricsView = vi.fn(async (workspaces: Ws[], days: number, workspace: string | null) => ({ workspaces: workspaces.map((w) => w.slug), days, workspace }));
vi.mock('@domains/metrics/view.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/metrics/view.js')>()),
  // A workspace per repo, by its name.
  visibleWorkspaces: async (repos: string[]) => repos.map((r) => ({ slug: r.split('/')[1], repos: [r] })),
  metricsView: (...args: [Ws[], number, string | null]) => metricsView(...args),
}));

const launchPortalWorker = vi.fn(async (_n: number) => {});
vi.mock('@domains/portal/launch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/portal/launch.js')>()),
  launchPortalWorker: (n: number) => launchPortalWorker(n),
}));
const { handleDashboard } = await import('./dashboard.js');
const ACCESS = { admin: false, repos: [{ repo: SC, role: 'todo' as const }] };
const SESSION = { login: 'valeria', token: 'gho_v' };

async function call(path: string, method = 'GET', body?: unknown, access: typeof ACCESS = ACCESS): Promise<{ status: number; body: any }> {
  const req = {
    method,
    url: path,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      if (body) yield Buffer.from(JSON.stringify(body));
    },
  } as unknown as IncomingMessage;
  const out = { status: 0, body: undefined as any };
  const res = {
    writeHead(status: number) {
      out.status = status;
      return res;
    },
    end(text?: string) {
      out.body = text ? JSON.parse(text) : undefined;
      return res;
    },
  } as unknown as ServerResponse;
  await handleDashboard(req, res, path.split('?')[0], SESSION, access);
  return out;
}

beforeAll(() => {
  for (const [id, repo] of [
    ['r-sc', SC],
    ['r-bm', BM],
  ])
    writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type: 'run_start', ...run(id, repo) }) + '\n');
});

describe('a session that sees only some repos', () => {
  it('gets a snapshot of only those: items, runs, queue, slow ticks and Claude accounts', async () => {
    const { status, body } = await call('/api/snapshot');
    expect(status).toBe(200);
    expect(body.repos).toEqual([SC]);
    expect(new Set(body.items.map((i: { repo: string }) => i.repo))).toEqual(new Set([SC]));
    expect(body.runner.queue.map((j: { repo: string }) => j.repo)).toEqual([SC]);
    expect(body.runner.tick.slow.map((s: { repo: string }) => s.repo)).toEqual([SC]);
    expect(body.usage.map((u: { account: string }) => u.account)).toEqual(['northwind']);
    expect(body.access).toEqual(ACCESS);
  });

  it('can neither see nor publish deploys without being an admin (#158)', async () => {
    expect((await call('/api/snapshot')).body.despliegues).toBe(false);
    expect((await call('/api/deploys')).status).toBe(403);
    expect((await call(`/api/deploys/${SC}/plan`, 'POST', { tag: 'v1', prs: 'all' })).status).toBe(403);
    expect((await call(`/api/deploys/${SC}/publish`, 'POST', { tag: 'v1', prs: 'all' })).status).toBe(403);
  });

  it('cannot see the metrics without being an admin (#222)', async () => {
    expect((await call('/api/metrics')).status).toBe(403);
    expect(metricsView).not.toHaveBeenCalled();
  });

  it("gets today's runs of only those", async () => {
    const { body } = await call('/api/today');
    expect(body.timeline.map((r: { repo: string }) => r.repo)).toEqual([SC]);
  });

  it("doesn't find anything of another repo by name", async () => {
    expect((await call(`/api/items/${encodeURIComponent(`${BM}#1`)}/detail`)).status).toBe(404);
    expect((await call(`/api/items/${encodeURIComponent(`${BM}#1`)}`)).status).toBe(404);
    expect((await call('/api/runs/r-bm')).status).toBe(404);
    expect((await call(`/api/evidence/${BM}/abc/a.png`)).status).toBe(404);
    expect((await call(`/api/repos/${BM}/issues`, 'POST', { title: 'x' })).status).toBe(404);
    expect((await call(`/api/items/${encodeURIComponent(`${BM}#1`)}/actions`, 'POST', { action: 'resolve-conflicts' })).status).toBe(404);
    expect((await call(`/api/items/${encodeURIComponent(`${BM}#2`)}/files`)).status).toBe(404);
    expect((await call(`/api/items/${encodeURIComponent(`${BM}#2`)}/files/content?path=a.ts`)).status).toBe(404);
    expect((await call(`/api/items/${encodeURIComponent(`${BM}#2`)}/files/presentation`)).status).toBe(404);
    expect((await call(`/api/items/${encodeURIComponent(`${BM}#2`)}/files/presentation`, 'POST', {})).status).toBe(404);
    expect(
      (
        await call(`/api/items/${encodeURIComponent(`${BM}#2`)}/files/presentation/questions`, 'POST', {
          headSha: 'abc1234',
          path: 'a.ts',
          part: 0,
          question: '¿Por qué?',
        })
      ).status,
    ).toBe(404);
    expect(
      (await call(`/api/items/${encodeURIComponent(`${BM}#2`)}/files/presentation/reviewed`, 'POST', { headSha: 'abc1234', path: 'a.ts', part: 0, on: true }))
        .status,
    ).toBe(404);
  });

  // #504: what Archivos and the decision bar will ask for, read ahead.
  it("reads a PR's files and the person's own ahead when its page opens, only of its repos", async () => {
    warmPrFiles.mockClear();

    await call(`/api/items/${encodeURIComponent(`${SC}#2`)}/detail`);
    await call(`/api/items/${encodeURIComponent(`${SC}#1`)}/detail`);
    await call(`/api/items/${encodeURIComponent(`${BM}#2`)}/detail`);

    await vi.waitFor(() => expect(warmPrFiles).toHaveBeenCalledTimes(1));
    expect(warmPrFiles).toHaveBeenCalledWith(expect.objectContaining({ productRepo: SC }), 2, SESSION);
  });

  it('still finds what is of its repos', async () => {
    expect((await call(`/api/items/${encodeURIComponent(`${SC}#1`)}/detail`)).status).toBe(200);
    expect((await call('/api/runs/r-sc')).status).toBe(200);
    expect((await call(`/api/items/${encodeURIComponent(`${SC}#2`)}/files`)).body).toMatchObject({ pr: 2, files: [{ path: 'a.ts' }] });
    expect((await call(`/api/items/${encodeURIComponent(`${SC}#2`)}/files/content?path=a.ts`)).body).toEqual({ sha: 'h', text: 'a\n' });
    expect((await call(`/api/items/${encodeURIComponent(`${SC}#2`)}/files/presentation`)).body).toEqual({
      headSha: 'h',
      presentation: null,
      questions: [],
      reviewed: [],
    });
  });

  it("sees the portal's requests of its repos only (#132)", async () => {
    const { createRequest } = await import('@domains/portal/requests.js');
    const sc = await createRequest({ userId: 'u', repo: SC, app: 'web', text: 'Hola', images: [{ ext: 'png', data: Buffer.from('x') }] });
    const bm = await createRequest({ userId: 'u', repo: BM, app: 'web', text: 'Hola', images: [] });
    expect((await call('/api/requests')).body.requests.map((r: { number: number }) => r.number)).toEqual([sc.number]);
    expect((await call('/api/snapshot')).body).toMatchObject({ pedidosTotal: 1, pedidos: [{ number: sc.number, waitsOn: 'ronin' }] });
    expect((await call(`/api/requests/${sc.number}`)).body).toMatchObject({ number: sc.number, person: 'Cuenta borrada', messages: [{ text: 'Hola' }] });
    expect((await call(`/api/requests/${bm.number}`)).status).toBe(404);
    // Only an image the request has, by its name.
    expect((await call(`/api/requests/${sc.number}/img/..%2F..%2Frequest.json`)).status).toBe(404);
    expect((await call(`/api/requests/${sc.number}/prototype/1`)).status).toBe(404);
    expect((await call(`/api/requests/${sc.number}/reproduction/1`)).status).toBe(404);
    // A reported error's reproduction: in its page, and its diff by round (#137).
    const { prototypePatchPath, updateRequest: update } = await import('@domains/portal/requests.js');
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { dirname } = await import('node:path');
    await mkdir(dirname(prototypePatchPath(sc.number, 'r1.diff')), { recursive: true });
    await writeFile(prototypePatchPath(sc.number, 'r1.diff'), '+[Fact]\n');
    await update(sc.number, (r) => {
      r.bug = { steps: 's', reproductions: [{ round: 1, reproduced: true, steps: [], summary: '', patch: 'r1.diff', messageId: 1, at: '' }] };
    });
    expect((await call(`/api/requests/${sc.number}/reproduction/1`)).body).toEqual({ patch: '+[Fact]\n' });
    expect((await call(`/api/requests/${sc.number}/prototype/1`)).status).toBe(404);
    expect((await call(`/api/requests/${sc.number}`)).body).toMatchObject({ bug: { steps: 's', reproductions: [{ round: 1 }] } });
    expect((await call('/api/requests')).body.requests[0]).toMatchObject({ bug: true });
    // The issue it became says so on its page.
    const { updateRequest } = await import('@domains/portal/requests.js');
    await updateRequest(sc.number, (r) => {
      r.issue = { number: 1, url: '' };
    });
    expect((await call(`/api/items/${encodeURIComponent(`${SC}#1`)}/detail`)).body.pedido).toEqual({ number: sc.number, title: 'Hola' });
  });

  it('sees and uploads the meetings of its repos only (#62)', async () => {
    const notes = 'Exportar pedidos: bodega pidió bajar a Excel la lista de pedidos con los filtros puestos.';
    const up = await call('/api/meetings', 'POST', { repo: SC, text: notes, title: 'Llamada con bodega', at: '2026-10-16T15:00:00.000Z' });
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ repo: SC, title: 'Llamada con bodega', by: 'valeria', status: 'pending', source: { kind: 'pasted' } });
    // Not to a repo it doesn't see.
    expect((await call('/api/meetings', 'POST', { repo: BM, text: notes })).body).toEqual({ error: 'Elige un repositorio de los que ves.' });
    // The same notes again: which meeting has them.
    expect(await call('/api/meetings', 'POST', { repo: SC, text: `  ${notes}\n` })).toEqual({
      status: 409,
      body: { error: `Esas notas ya se subieron: R-${up.body.number}.`, number: up.body.number },
    });
    const { createMeeting } = await import('@domains/meetings/meetings.js');
    const { extractPasted } = await import('@domains/meetings/extract.js');
    const bm = await createMeeting({ repo: BM, by: 'otra', notes: extractPasted(`De Contoso. ${notes}`) });
    expect((await call('/api/meetings')).body.meetings.map((m: { number: number }) => m.number)).toEqual([up.body.number]);
    expect((await call('/api/snapshot')).body.reunionesPorRevisar).toBe(0);
    expect((await call(`/api/meetings/${up.body.number}`)).body).toMatchObject({ text: notes, original: false, events: [{ kind: 'uploaded', by: 'valeria' }] });
    expect((await call(`/api/meetings/${bm.number}`)).status).toBe(404);
    expect((await call(`/api/meetings/${bm.number}/original`)).status).toBe(404);
    expect((await call(`/api/meetings/${up.body.number}/original`)).status).toBe(404);
    // ronin reads it as soon as it's up.
    expect(launchMeetingWorker).toHaveBeenCalledWith(up.body.number);
    // Asking again: only after a failed reading, and only for its repos.
    expect((await call(`/api/meetings/${up.body.number}/retry`, 'POST', {})).status).toBe(409);
    const { updateMeeting } = await import('@domains/meetings/meetings.js');
    await updateMeeting(up.body.number, (m) => {
      m.status = 'failed';
    });
    await updateMeeting(bm.number, (m) => {
      m.status = 'failed';
    });
    expect((await call(`/api/meetings/${bm.number}/retry`, 'POST', {})).status).toBe(404);
    expect((await call(`/api/meetings/${bm.number}/approve`, 'POST', { items: [{ id: 'i1' }] })).status).toBe(404);
    expect((await call(`/api/meetings/${bm.number}/discard`, 'POST', {})).status).toBe(404);
    // Nothing to approve yet: it has no proposals.
    expect((await call(`/api/meetings/${up.body.number}/approve`, 'POST', { items: [{ id: 'i1' }] })).status).toBe(409);
    launchMeetingWorker.mockClear();
    expect((await call(`/api/meetings/${up.body.number}/retry`, 'POST', {})).body).toEqual({ ok: true });
    expect(launchMeetingWorker).toHaveBeenCalledWith(up.body.number);
    expect((await call(`/api/meetings/${up.body.number}`)).body).toMatchObject({
      status: 'pending',
      events: [{ kind: 'uploaded' }, { kind: 'retried', by: 'valeria' }],
    });
  });

  it('decides a request waiting for the team only in its repos, with the permission each decision needs (#353)', async () => {
    const { createRequest, getRequest, updateRequest } = await import('@domains/portal/requests.js');
    const waiting = async (repo: string) => {
      const r = await createRequest({ userId: 'u', repo, app: 'web', text: 'Un ajuste', images: [] });
      await updateRequest(r.number, (x) => {
        x.status = 'awaiting-dev';
      });
      return r.number;
    };
    const bm = await waiting(BM);
    expect((await call(`/api/requests/${bm}/decision`, 'POST', { decision: 'review' })).status).toBe(404);
    expect((await call(`/api/requests/${bm}/messages`, 'POST', { text: 'Hola' })).status).toBe(404);
    const sc = await waiting(SC);
    expect((await call('/api/requests')).body.requests.find((r: { number: number }) => r.number === sc)).toMatchObject({
      status: 'awaiting-dev',
      waitsOn: 'team',
    });
    const actionsOnly = {
      admin: false,
      repos: [{ repo: SC, role: 'todo' as const, perms: { notas: false, aprobar: false, acciones: true, desplegar: false } }],
    };
    const deploy = await call(`/api/requests/${sc}/decision`, 'POST', { decision: 'deploy' }, actionsOnly);
    expect([deploy.status, deploy.body.error]).toEqual([403, expect.stringMatching(/desplegar/)]);
    expect((await call(`/api/requests/${sc}/decision`, 'POST', { decision: 'decline' }, actionsOnly)).body.error).toMatch(/motivo/);
    const reviewed = await call(`/api/requests/${sc}/decision`, 'POST', { decision: 'review' }, actionsOnly);
    expect(reviewed.body).toMatchObject({ status: 'approved', devDecision: { kind: 'review', by: 'valeria' } });
    expect(launchPortalWorker).toHaveBeenCalledWith(sc);
    expect((await call(`/api/requests/${sc}/decision`, 'POST', { decision: 'review' }, actionsOnly)).body.error).toMatch(/ya no espera/);
    // Deploying it keeps the token sealed, never in what the page reads.
    const other = await waiting(SC);
    const deployer = {
      admin: false,
      repos: [{ repo: SC, role: 'todo' as const, perms: { notas: false, aprobar: false, acciones: true, desplegar: true } }],
    };
    const deployed = await call(`/api/requests/${other}/decision`, 'POST', { decision: 'deploy' }, deployer);
    expect(deployed.body.devDecision).toEqual({ kind: 'deploy', by: 'valeria', at: expect.any(String) });
    expect(JSON.stringify(deployed.body)).not.toContain('gho_v');
    expect((await getRequest(other))?.devDecision?.token).toMatch(/^s1\./);
  });

  it('closes a request without an issue only in its repos, with the repo actions and a reason (#404)', async () => {
    const { createRequest, getRequest, updateRequest } = await import('@domains/portal/requests.js');
    const asking = async (repo: string) => {
      const r = await createRequest({ userId: 'u', repo, app: 'web', text: 'Un ajuste', images: [] });
      await updateRequest(r.number, (x) => {
        x.status = 'asking';
      });
      return r.number;
    };
    expect((await call(`/api/requests/${await asking(BM)}/close`, 'POST', { reason: 'No aplica' })).status).toBe(404);
    const sc = await asking(SC);
    expect((await call(`/api/requests/${sc}/close`, 'POST', { reason: ' ' })).body.error).toMatch(/motivo/);
    const closed = await call(`/api/requests/${sc}/close`, 'POST', { reason: 'Ya existe en otra pantalla.' });
    expect(closed.body).toMatchObject({ status: 'declined', expiry: null });
    expect((await getRequest(sc))?.events?.at(-1)).toMatchObject({ kind: 'closed', status: 'declined', by: 'valeria' });
    expect((await call(`/api/requests/${sc}/close`, 'POST', { reason: 'Otra vez' })).body.error).toMatch(/ya no se puede cerrar/);
  });

  it('reads only a file the PR changes (#111)', async () => {
    expect((await call(`/api/items/${encodeURIComponent(`${SC}#2`)}/files/content?path=.env`)).status).toBe(404);
  });
  it('refuses what a read-only member asks, whatever the page shows (#174)', async () => {
    const readOnly = {
      admin: false,
      repos: [{ repo: SC, role: 'todo' as const, perms: { notas: false, aprobar: false, acciones: false, desplegar: false } }],
    };
    const refused = async (path: string, body: unknown) => {
      const out = await call(path, 'POST', body, readOnly);
      expect(out.status, path).toBe(403);
      return out.body.error as string;
    };
    expect(await refused(`/api/items/${encodeURIComponent(`${SC}#1`)}/actions`, { action: 'assign' })).toMatch(/acciones del tablero/);
    await refused(`/api/repos/${SC}/issues`, { title: 'x', body: 'y', after: 'none' });
    await refused(`/api/items/${encodeURIComponent(`${SC}#2`)}/files/actions`, { action: 'comment', path: 'a.ts', body: 'x' });
    await refused(`/api/items/${encodeURIComponent(`${SC}#2`)}/files/presentation`, {});
    await refused(`/api/items/${encodeURIComponent(`${SC}#2`)}/files/presentation/questions`, {
      headSha: 'abc1234',
      path: 'a.ts',
      part: 0,
      question: '¿Por qué?',
    });
    expect(await refused('/api/meetings', { repo: SC, text: 'notas de la reunión' })).toMatch(/subir notas/);
    const { createRequest } = await import('@domains/portal/requests.js');
    const asked = (await createRequest({ userId: 'u', repo: SC, app: 'web', text: 'x', images: [] })).number;
    expect(await refused(`/api/requests/${asked}/decision`, { decision: 'review' })).toMatch(/acciones del tablero/);
    expect(await refused(`/api/requests/${asked}/messages`, { text: 'Hola' })).toMatch(/acciones del tablero/);
    expect(await refused(`/api/requests/${asked}/close`, { reason: 'No aplica' })).toMatch(/acciones del tablero/);
    await refused(`/api/deploys/${SC}/plan`, { tag: 'v1', prs: 'all' });
    expect((await call('/api/snapshot', 'GET', undefined, readOnly)).body.despliegues).toBe(false);
    expect((await call('/api/settings/users', 'GET', undefined, readOnly)).status).toBe(403);
  });

  it('gives a member only their own profile in Ajustes (#174)', async () => {
    const view = await call('/api/settings');
    expect(view.status).toBe(200);
    expect(view.body.me).toEqual({ login: 'valeria', admin: false });
    expect(view.body.valores).toBeUndefined();
    expect((await call('/api/settings/log')).status).toBe(403);
    expect((await call('/api/settings/values', 'POST', { key: 'portal.dailyLimit', value: 50 })).status).toBe(403);
  });
});

describe('an admin (#222)', () => {
  const ADMIN = {
    admin: true,
    repos: [
      { repo: SC, role: 'admin' as const },
      { repo: BM, role: 'admin' as const },
    ],
  };

  it('gets the metrics of every workspace it sees, or of the one asked (#839)', async () => {
    const workspaces = [SC, BM].map((r) => r.split('/')[1]);

    expect((await call('/api/metrics', 'GET', undefined, ADMIN as never)).body).toEqual({ workspaces, days: 30, workspace: null });
    expect((await call(`/api/metrics?days=7&workspace=${workspaces[1]}`, 'GET', undefined, ADMIN as never)).body).toEqual({
      workspaces,
      days: 7,
      workspace: workspaces[1],
    });
  });

  it('is told what it asked wrong', async () => {
    expect((await call('/api/metrics?days=14', 'GET', undefined, ADMIN as never)).status).toBe(400);
    expect((await call('/api/metrics?workspace=otro', 'GET', undefined, ADMIN as never)).status).toBe(404);
  });
});

// #368: the page's own measure, from a click to its result.
describe('the time of a click', () => {
  it('is summed up with the routes, only for the kinds the page measures', async () => {
    const { onClickTiming } = await import('@platform/timing.js');
    const seen: Array<[string, number]> = [];
    onClickTiming((kind, ms) => seen.push([kind, ms]));
    expect((await call('/api/timings', 'POST', { what: 'comentar', ms: 840 })).status).toBe(200);
    expect((await call('/api/timings', 'POST', { what: 'otra-cosa', ms: 840 })).status).toBe(400);
    expect((await call('/api/timings', 'POST', { what: 'decision', ms: -1 })).status).toBe(400);
    expect(seen).toEqual([['comentar', 840]]);
  });
});
