import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { config, LABEL_AUTO_MERGE, LABEL_PORTAL } from '@platform/config/config.js';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: vi.fn(async () => {}) }));

// GitHub's issues aren't touched: the repo's tracker is Linear.
const gh = {
  addIssueLabel: vi.fn(async (..._args: unknown[]) => {}),
  closeIssueNotPlanned: vi.fn(async (..._args: unknown[]) => true),
  commentOnIssue: vi.fn(async (..._args: unknown[]) => {}),
  createIssue: vi.fn(async (..._args: unknown[]) => ({ number: 1, url: '' })),
  getIssueAssignees: vi.fn(async (..._args: unknown[]) => []),
  getIssueState: vi.fn(async (..._args: unknown[]) => ({ state: 'OPEN', stateReason: '' })),
  getPullRequestStatus: vi.fn(async (..._args: unknown[]) => ({ state: 'OPEN' })),
  listIssuesWithLabel: vi.fn(async (..._args: unknown[]) => []),
  listPrClosingIssues: vi.fn(async (..._args: unknown[]) => ({})),
};
vi.mock('@platform/github/github.js', () => gh);
const asUser = { closeIssue: vi.fn(async (..._args: unknown[]) => {}), commentOnIssue: vi.fn(async (..._args: unknown[]) => {}), approvePr: vi.fn() };
vi.mock('@platform/github/github-as-user.js', () => asUser);
const publishEvidence = vi.fn(async (..._args: unknown[]) => 'abc123');
vi.mock('@domains/runtime/evidence-store.js', () => ({ publishEvidence, evidenceUrl: (sha: string, path: string) => `https://github.com/${sha}/${path}` }));

const REPO = 'northwind/shoppingcart';
const entry = { productRepo: REPO, productRepoPath: '/repo', portal: { name: 'Northwind', apps: { backoffice: { name: 'Backoffice' } } } };
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => entry,
  currentRepo: () => entry,
  withActiveRepo: async (_e: unknown, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [entry] }));

// The registry gives the workspace's tracker: the fake, as Linear (with images).
const tracker = vi.hoisted(() => ({ issues: null as IssuesIntegration | null }));
vi.mock('@platform/integrations/registry/registry.js', () => ({
  connectionRegistry: () => ({ resolve: async () => tracker.issues, forget: () => {} }),
}));

// The repo's code integration: the fake host, with the PR 77.
const fakeCode = vi.hoisted(() => ({ code: null as FakeCode | null }));
vi.mock('@platform/integrations/registry/code-of.js', async () => {
  const { repoCodeOf } = await import('./fake-repo-code.js');

  return { codeOf: async (repo: string) => repoCodeOf(fakeCode.code!, repo), personIdentity: async (login: string) => ({ id: login, login }) };
});

const { createUser } = await import('@domains/access/accounts.js');
const { pr } = await import('./fake-repo-code.js');
const { createRequest, getRequest, prototypePatchPath, requestImagePath, updateRequest } = await import('../requests.js');
const { cancelComment, issueMarker, openPortalIssue } = await import('../issue.js');
const { syncRequestProgress } = await import('../progress.js');
const { ingestTracker } = await import('@domains/model/ingest.js');
const { cancelRequest, TAKEN } = await import('../cancel.js');
const { teamClose } = await import('../team-close.js');
const { writeToPerson } = await import('../team-conversation.js');
const { requestWorkChanges, requestWorkItem } = await import('../tracker.js');
const { devDecide } = await import('../dev-decision.js');

// A portal request in a repo whose issues are in Linear (#501, B7d): its
// issue is a work of the model, created and followed through the issues
// contract, against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('a portal request with its issues in Linear', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let fake: FakeIssues;
  let project: string;
  let code: string;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    setDb(db);
  });
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  beforeEach(async () => {
    for (const table of [
      'outbox',
      'events',
      'blocks',
      'external_refs',
      'tasks',
      'changes',
      'works',
      'requests',
      'projects',
      'workspaces',
      'connections',
      'portal_requests',
      'portal_users',
    ] as const)
      await db.deleteFrom(table).execute();
    await rm(config.portal.dataDir, { recursive: true, force: true });
    for (const fn of [...Object.values(gh), ...Object.values(asUser), publishEvidence]) fn.mockClear();

    const linear = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', credential_kind: 'api_key', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    code = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['code'], actor_profile: 'app', credential_kind: 'app', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    fake = new FakeIssues({ connectionId: linear, images: true });
    tracker.issues = fake;
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'default', name: 'Tienda', issues_connection_id: linear, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
  });

  async function request(status: 'approved' | 'big'): Promise<number> {
    const user = await createUser({ email: `mf${Math.random()}@x.com`, name: 'María Fernández', grants: [], createdBy: 'oskr814' });
    const r = await createRequest({
      userId: user.id,
      repo: REPO,
      app: 'backoffice',
      text: 'El total en negrita',
      images: [{ ext: 'png', data: Buffer.from('x') }],
    });
    for (const file of ['p1-antes-1.png', 'p1-despues-1.png']) {
      await mkdir(dirname(requestImagePath(r.number, file)), { recursive: true });
      await writeFile(requestImagePath(r.number, file), file);
    }
    await mkdir(dirname(prototypePatchPath(r.number, '1.diff')), { recursive: true });
    await writeFile(prototypePatchPath(r.number, '1.diff'), 'diff --git a/O.tsx b/O.tsx\n+font-bold\n');
    await updateRequest(r.number, (x) => {
      x.title = 'Total en negrita';
      x.status = status;
      x.verdict =
        status === 'approved'
          ? { kind: 'minor', proposal: 'El total se ve en negrita.', summary: 'OrdersPage.tsx', at: '' }
          : { kind: 'big', reason: 'Toca la facturación.', summary: 'Varias pantallas', at: '' };
      x.messages.push({
        id: 2,
        from: 'ronin',
        text: 'Así quedaría',
        images: ['p1-antes-1.png', 'p1-despues-1.png'],
        captions: ['Antes: hoy', 'Después: en negrita'],
        at: '',
      });
      x.prototypes = [{ round: 1, summary: 'Agrega font-bold', patch: '1.diff', messageId: 2, at: '' }];
    });
    return r.number;
  }

  const workOf = async (n: number) => (await getRequest(n))!.work!;
  const flush = () => new Promise((resolve) => setTimeout(resolve, 50));

  it('approved, its work is created in Linear and delegated, with its images uploaded there and no HTML', async () => {
    const n = await request('approved');

    await openPortalIssue(n);
    await openPortalIssue(n);

    const r = (await getRequest(n))!;
    expect(r.issue).toBeUndefined();
    expect(r.work).toMatchObject({ key: 'ENG-1' });
    expect(r.events?.filter((e) => e.kind === 'work')).toEqual([expect.objectContaining({ kind: 'work', key: 'ENG-1', team: false })]);
    const body = (await fake.get(r.work!.ref)).body;
    expect(body).toContain(issueMarker(n));
    expect(body).not.toMatch(/<details>|<img/);
    expect(body).toMatch(/!\[Después: en negrita\]\(https:\/\/tracker\.example\.com\/uploads\/\d+\/P-\d+-despues-1\.png\)/);
    expect(fake.images.size).toBe(3);
    expect(fake.world.created(r.work!.ref).labels).toEqual([LABEL_PORTAL]);
    const modelRequest = await db.selectFrom('requests').select(['id', 'legacy_portal_number']).executeTakeFirstOrThrow();
    const work = await db.selectFrom('works').select(['id', 'origin', 'state', 'request_id', 'options']).executeTakeFirstOrThrow();
    expect(work).toEqual({ id: r.work!.id, origin: 'request', state: 'ready', request_id: modelRequest.id, options: { portal: n, autonomy: 'review' } });
    expect(modelRequest.legacy_portal_number).toBe(n);
    expect(gh.createIssue).not.toHaveBeenCalled();
    expect(publishEvidence).not.toHaveBeenCalled();
  });

  it('a worker that died after creating it finds its work, without delegating it again', async () => {
    const n = await request('approved');
    await openPortalIssue(n);
    const first = await workOf(n);
    await db.updateTable('works').set({ state: 'in_progress' }).execute();
    await updateRequest(n, (r) => {
      delete r.work;
    });
    const uploaded = fake.images.size;

    await openPortalIssue(n);

    expect((await workOf(n)).id).toBe(first.id);
    expect(await db.selectFrom('works').select(['id', 'state']).execute()).toEqual([{ id: first.id, state: 'in_progress' }]);
    expect(fake.images.size).toBe(uploaded);
  });

  it("follows the PR ronin opened for its work, from the model's change", async () => {
    fakeCode.code = new FakeCode();
    await pr(fakeCode.code, REPO, 77);
    const n = await request('approved');
    await openPortalIssue(n);
    const work = await workOf(n);
    const change = (
      await db
        .insertInto('changes')
        .values({ project_id: project, work_id: work.id, branch: 'ronin/eng-1', state: 'open' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'change', entity_id: change, connection_id: code, kind: 'change', external_id: `${REPO}#77` })
      .execute();

    await syncRequestProgress();

    expect((await getRequest(n))!.pr).toBe(77);
    expect(gh.addIssueLabel).toHaveBeenCalledWith(77, LABEL_AUTO_MERGE);
    expect(gh.listPrClosingIssues).not.toHaveBeenCalled();
  });

  it('decided by its autonomy, its work keeps that level and its technical proposal, for its PR to go alone (#838)', async () => {
    const n = await request('approved');
    const technical = {
      proposal: {
        files: ['apps/backoffice/src/Orders.tsx'],
        creates: { screen: false, route: false, endpoint: false },
        schema: false,
        dependencies: [],
        integrations: [],
        approach: '',
        ruleDefined: true,
        found: true,
      },
      estimate: { scope: 'A1' as const, reasons: [] },
      at: '',
    };
    await updateRequest(n, (x) => {
      x.devDecision = { kind: 'review', by: 'ronin', at: '', autonomy: 'tacit' };
      x.technical = technical;
    });

    await openPortalIssue(n);

    const work = await workOf(n);
    const { options } = await db.selectFrom('works').select('options').where('id', '=', work.id).executeTakeFirstOrThrow();
    expect(options).toEqual({ portal: n, autonomy: 'tacit', technical: { ...technical, app: 'backoffice' } });
  });

  it("a big one's PR is its work's open slice, else its last merged one", async () => {
    const n = await request('big');
    await openPortalIssue(n);
    const work = await workOf(n);
    const slice = async (pr: number, state: 'open' | 'merged') => {
      const change = (
        await db
          .insertInto('changes')
          .values({ project_id: project, work_id: work.id, branch: `ronin/eng-1/slice-${pr}`, state })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
      await db
        .insertInto('external_refs')
        .values({ entity_type: 'change', entity_id: change, connection_id: code, kind: 'change', external_id: `${REPO}#${pr}` })
        .execute();
    };

    await slice(80, 'merged');
    await slice(81, 'merged');
    const merged = await requestWorkChanges(db, [{ work, repo: REPO }]);
    await slice(82, 'open');
    const open = await requestWorkChanges(db, [{ work, repo: REPO }]);

    expect(merged.get(work.id)).toBe(81);
    expect(open.get(work.id)).toBe(82);
  });

  it("the team's isn't delegated; closed in Linear as not planned, its work ends and the request is declined", async () => {
    const n = await request('big');
    await openPortalIssue(n);
    const work = await workOf(n);
    expect((await db.selectFrom('works').select('state').executeTakeFirstOrThrow()).state).toBe('new');
    await syncRequestProgress();
    expect((await getRequest(n))!.status).toBe('big');

    // The model reads the close from Linear (ingest.ts), and the request follows its work.
    fake.world.close(work.ref, 'not_planned');
    await ingestTracker({ db, repo: REPO, issues: fake });
    await syncRequestProgress();

    expect((await getRequest(n))!.status).toBe('declined');
  });

  it("opens in the tablero as its workspace's item", async () => {
    const n = await request('big');
    await openPortalIssue(n);
    const work = await workOf(n);

    const item = await requestWorkItem(db, work);

    expect(item).toBe(`default/${work.key}`);
  });

  it("can't be cancelled once someone took it; otherwise its work is discarded, saying why", async () => {
    const n = await request('big');
    await openPortalIssue(n);
    const work = await workOf(n);
    fake.world.assign(work.ref, { id: 'u-ana', login: 'ana' });

    await expect(cancelRequest(n, async () => [entry as RepoEntry])).rejects.toThrow(TAKEN);

    fake.world.assign(work.ref, null);
    await cancelRequest(n, async () => [entry as RepoEntry]);
    await flush();

    expect((await getRequest(n))!.status).toBe('cancelled');
    expect((await db.selectFrom('works').select('state').executeTakeFirstOrThrow()).state).toBe('discarded');
    expect(fake.world.comments(work.ref).map((c) => c.body)).toEqual([expect.stringContaining(cancelComment(n))]);
    expect(gh.closeIssueNotPlanned).not.toHaveBeenCalled();
  });

  it('closed by the team from the tablero, without a GitHub session: discarded, and the comment says who asked for it', async () => {
    const n = await request('big');
    await openPortalIssue(n);
    const work = await workOf(n);

    const closed = await teamClose(n, { reason: 'Lo cubre el próximo trimestre.', by: 'ana' });

    expect(closed.status).toBe('declined');
    expect((await db.selectFrom('works').select('state').executeTakeFirstOrThrow()).state).toBe('discarded');
    const [comment] = fake.world.comments(work.ref);
    expect(comment.body).toContain('> Lo cubre el próximo trimestre.');
    expect(comment.body).toContain('_A pedido de @ana._');
    expect(asUser.closeIssue).not.toHaveBeenCalled();
  });

  it('a dev declines the big one: it closes as the team closes it, its work discarded', async () => {
    const n = await request('big');
    await openPortalIssue(n);

    const decided = await devDecide(n, { decision: 'decline', reason: 'Lo cubre otro pedido.', by: 'ana' });

    expect(decided.status).toBe('declined');
    expect((await db.selectFrom('works').select('state').executeTakeFirstOrThrow()).state).toBe('discarded');
  });

  it("a big one can't be redone like a proposal, nor decided once its PR is open", async () => {
    const n = await request('big');
    await openPortalIssue(n);

    const redo = devDecide(n, { decision: 'redirect', approach: 'Otra forma', by: 'ana' });
    await expect(redo).rejects.toThrow('no tiene una propuesta que rehacer');
    await updateRequest(n, (r) => {
      r.pr = 31;
    });
    const late = devDecide(n, { decision: 'review', by: 'ana' });

    await expect(late).rejects.toThrow('ya no espera la decisión');
    expect((await db.selectFrom('works').select('state').executeTakeFirstOrThrow()).state).toBe('new');
  });

  it("copies what the team writes to the person to its work's issue", async () => {
    const n = await request('big');
    await openPortalIssue(n);
    const work = await workOf(n);

    await writeToPerson(n, { text: '¿Desde qué fecha?', images: [], by: 'ana' });

    expect(fake.world.comments(work.ref).map((c) => c.body)).toEqual([expect.stringContaining('¿Desde qué fecha?')]);
    expect(gh.commentOnIssue).not.toHaveBeenCalled();
  });
});
