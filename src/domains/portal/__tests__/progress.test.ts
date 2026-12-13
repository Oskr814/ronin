import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rm } from 'node:fs/promises';
import { config, LABEL_AUTO_MERGE } from '@platform/config/config.js';
import { createUser, setMailPrefs } from '@domains/access/accounts.js';
import { createRequest, getRequest, updateRequest, type PortalRequest } from '../requests.js';
import type { RequestProgress } from '../tracker.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { autoMergeOf } from '@domains/model/pr-flags.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { NOT_CONNECTED } from '@platform/integrations/registry/code-of.js';
import { pr, repoCodeOf } from './fake-repo-code.js';

// The portal is in the database (#831).
const db = useTestDb([
  'pr_flags',
  'portal_requests',
  'portal_users',
  'meetings',
  'deploys',
  'portal_updates',
  'dashboard_sessions',
  'quotas',
  'repo_state',
  'locks',
  'lock_waits',
  'runs',
  'settings_log',
]);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const sendMail = vi.fn(async () => {});
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: (...args: unknown[]) => sendMail(...(args as [])) }));
const addIssueLabel = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/github/github.js', () => ({
  addIssueLabel: (...args: unknown[]) => addIssueLabel(...args),
  removeIssueLabel: vi.fn(),
}));
// The repo's code integration: the fake host, with the PRs 950 and 951.
let code = new FakeCode();
const personIdentity = vi.fn(async (login: string) => ({ id: `id-${login}`, login }));
vi.mock('@platform/integrations/registry/code-of.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/integrations/registry/code-of.js')>()),
  codeOf: async (repo: string) => repoCodeOf(code, repo),
  personIdentity: (login: string) => personIdentity(login),
}));
const saveResolved = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@domains/knowledge/knowledge.js', () => ({ saveResolved: (...args: unknown[]) => saveResolved(...args) }));
const noteMergedChange = vi.fn(async (..._args: unknown[]) => null);
vi.mock('@domains/develop/autonomy/outcomes.js', () => ({ noteMergedChange: (...args: unknown[]) => noteMergedChange(...args) }));
const team: { notifyTo?: string[] } = {};
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({
    productRepo: 'northwind/shoppingcart',
    productRepoPath: '/repo',
    portal: { name: 'Northwind', apps: { backoffice: { name: 'Backoffice' } }, ...team },
  }),
}));
// Where each request's work is in the model, by its id.
const model = new Map<string, RequestProgress>();
const requestWorkProgress = vi.fn(async (_db: unknown, work: { id: string }) => model.get(work.id) ?? null);
vi.mock('../tracker.js', () => ({ requestWorkProgress: (...args: [unknown, { id: string }]) => requestWorkProgress(...args) }));

const { closedReply, dropCloseNote, noteClosing } = await import('../close-note.js');
const { DECLINED_REPLY, DEPLOY_READY_REPLY, DONE_REPLY, FIX_READY_REPLY, FIXED_REPLY, followedRepos, PR_READY_REPLY, RESOLVED_REPLY, syncRequestProgress } =
  await import('../progress.js');
const { seal } = await import('@platform/crypto/sealed.js');

const REPO = 'northwind/shoppingcart';
const workOf = (n: number) => ({
  id: `w${n}`,
  key: `ENG-${n}`,
  url: `https://linear.app/x/issue/ENG-${n}`,
  ref: { connectionId: 'c1', kind: 'work' as const, id: `l-${n}` },
});
const at = (work: number, state: RequestProgress['state'], changes: RequestProgress['changes'] = []) => model.set(`w${work}`, { state, changes });

async function approvedRequest(over: Partial<PortalRequest> = {}): Promise<number> {
  const user = await createUser({ email: `mf${Math.random()}@x.com`, name: 'María Fernández', grants: [], createdBy: 'oskr814' });
  // Every group on (#461): what these tests check is what each email says.
  await setMailPrefs(user.id, { answer: true, updates: true });
  const r = await createRequest({ userId: user.id, repo: REPO, app: 'backoffice', text: 'El total en negrita', images: [] });
  await updateRequest(r.number, (x) => {
    x.title = 'Total en negrita en Gestionar pedidos';
    x.status = 'approved';
    x.verdict = { kind: 'minor', proposal: 'El total se ve en negrita.', summary: 'OrdersPage.tsx', at: '' };
    x.work = workOf(901);
    Object.assign(x, over);
  });

  return r.number;
}

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  model.clear();
  for (const fn of [sendMail, addIssueLabel, personIdentity, saveResolved, noteMergedChange]) fn.mockClear();
  code = new FakeCode();
  await pr(code, REPO, 950, { 'O.tsx': '<b>total</b>' });
  await pr(code, REPO, 951);
  requestWorkProgress.mockImplementation(async (_db, work) => model.get(work.id) ?? null);
});

describe('a portal request, by its work in the model (#838)', () => {
  it('turns auto-merge on for the PR ronin opened, with its label, tells the team, and keeps the person posted', async () => {
    const n = await approvedRequest();
    at(901, 'in_review', [{ pr: 950, state: 'open' }]);

    await syncRequestProgress();
    const r = (await getRequest(n))!;
    sendMail.mockClear();
    await syncRequestProgress();

    expect(await autoMergeOf(db(), 'northwind/shoppingcart', 950)).toBe(true);
    expect(addIssueLabel).toHaveBeenCalledOnce();
    expect(addIssueLabel).toHaveBeenCalledWith(950, LABEL_AUTO_MERGE);
    expect(r).toMatchObject({ status: 'approved', pr: 950 });
    expect(r.messages.at(-1)?.text).toBe(PR_READY_REPLY);
    expect(r.events).toEqual([
      { kind: 'pr', number: 950, at: expect.any(String) },
      { kind: 'mail', to: 'team', subject: expect.stringContaining('Pull request para aprobar'), ok: true, at: expect.any(String) },
    ]);
    // The next pass: nothing new until it merges.
    expect(sendMail).not.toHaveBeenCalled();
    expect((await getRequest(n))?.status).toBe('approved');
  });

  it("tells only the repo's own team when its portal block lists one", async () => {
    team.notifyTo = ['ana@x.com', 'luis@x.com'];
    const n = await approvedRequest();
    at(901, 'in_review', [{ pr: 950, state: 'open' }]);

    try {
      await syncRequestProgress();
    } finally {
      delete team.notifyTo;
    }

    expect((sendMail.mock.calls as unknown as Array<[{ to: string }]>).map(([mail]) => mail.to)).toEqual(['ana@x.com, luis@x.com']);
    expect((await getRequest(n))?.pr).toBe(950);
  });

  it('a dev chose to deploy it (#353): its PR is approved as them, once, and their token goes', async () => {
    (config.dashboard as { sessionSecret: string }).sessionSecret = 's'.repeat(40);
    const token = seal('gho_inventado', config.dashboard.sessionSecret, 'dev-decision');
    const n = await approvedRequest({ devDecision: { kind: 'deploy', by: 'ana-dev', at: '', token } });
    at(901, 'in_review', [{ pr: 950, state: 'open' }]);

    await syncRequestProgress();

    const r = (await getRequest(n))!;
    expect(personIdentity).toHaveBeenCalledWith('ana-dev');
    expect((await code.getChange(code.changeRef({ repo: REPO }, 950))).reviews).toEqual([
      expect.objectContaining({ author: { id: 'id-ana-dev', login: 'ana-dev' }, state: 'approved', body: expect.stringContaining(`P-${n}`) }),
    ]);
    expect(r.devDecision).toEqual({ kind: 'deploy', by: 'ana-dev', at: '' });
    expect(r.events?.slice(0, 2)).toEqual([
      { kind: 'pr', number: 950, at: expect.any(String) },
      { kind: 'pr-approved', number: 950, by: 'ana-dev', ok: true, at: expect.any(String) },
    ]);
    expect(r.messages.at(-1)?.text).toBe(DEPLOY_READY_REPLY);
    expect((sendMail.mock.calls[0] as unknown as [{ text: string }])[0].text).toContain('ana-dev eligió aprobarlo y desplegarlo');
  });

  it('deploying it when the dev can no longer write as themselves, the PR waits for an approval and the request says so', async () => {
    (config.dashboard as { sessionSecret: string }).sessionSecret = 's'.repeat(40);
    const token = seal('gho_revocado', config.dashboard.sessionSecret, 'dev-decision');
    const n = await approvedRequest({ devDecision: { kind: 'deploy', by: 'ana-dev', at: '', token } });
    at(901, 'in_review', [{ pr: 950, state: 'open' }]);
    personIdentity.mockRejectedValueOnce(new IntegrationError('unauthorized', NOT_CONNECTED));

    await syncRequestProgress();

    const r = (await getRequest(n))!;
    expect(r.devDecision?.token).toBeUndefined();
    expect(r.events?.[1]).toMatchObject({ kind: 'pr-approved', ok: false });
    expect(r.messages.at(-1)?.text).toBe(PR_READY_REPLY);
  });

  it('once merged, tells the person it goes out in the next release, and notes it in the bitácora', async () => {
    const n = await approvedRequest({ pr: 950 });
    at(901, 'done', [{ pr: 950, state: 'merged' }]);

    await syncRequestProgress();

    const r = (await getRequest(n))!;
    expect(r.status).toBe('done');
    expect(r.messages.at(-1)?.text).toBe(DONE_REPLY);
    expect(sendMail.mock.calls[0]).toMatchObject([{ subject: expect.stringMatching(/^Listo, sale en la próxima actualización/) }, expect.any(String)]);
    expect(r.events?.map((e) => [e.kind, 'status' in e ? e.status : 'to' in e ? e.to : ''])).toEqual([
      ['closed', 'done'],
      ['mail', 'person'],
    ]);
    expect(saveResolved).toHaveBeenCalledWith('backoffice', expect.objectContaining({ request: n, pr: 950, files: ['O.tsx'] }));
    expect(noteMergedChange).toHaveBeenCalledWith(expect.objectContaining({ pr: 950, source: 'portal', requestNumber: n }));
  });

  it("a reported error's fix: the team approves it, then the person hears it's corrected", async () => {
    const n = await approvedRequest({ status: 'fixing', bug: { steps: 's', reproductions: [] } });
    at(901, 'in_review', [{ pr: 950, state: 'open' }]);

    await syncRequestProgress();
    const ready = (await getRequest(n))!;
    const [teamMail] = sendMail.mock.calls[0] as unknown as [{ subject: string; text: string }];
    sendMail.mockClear();
    at(901, 'done', [{ pr: 950, state: 'merged' }]);
    await syncRequestProgress();

    expect(ready.messages.at(-1)?.text).toBe(FIX_READY_REPLY);
    expect(teamMail).toMatchObject({
      subject: expect.stringContaining('Pull request para aprobar'),
      text: expect.stringContaining('Es el arreglo de un error que reportó'),
    });
    expect(await getRequest(n)).toMatchObject({ status: 'done', messages: expect.arrayContaining([expect.objectContaining({ text: FIXED_REPLY })]) });
    expect(sendMail.mock.calls[0]).toMatchObject([{ text: expect.stringContaining('ya está corregido') }, expect.any(String)]);
  });

  it('a PR closed without merging is forgotten, and the next change is the one', async () => {
    const n = await approvedRequest({ pr: 950 });
    at(901, 'in_progress', [{ pr: 950, state: 'closed' }]);

    await syncRequestProgress();
    const forgotten = (await getRequest(n))!;
    at(901, 'in_review', [
      { pr: 950, state: 'closed' },
      { pr: 951, state: 'open' },
    ]);
    await syncRequestProgress();

    expect(forgotten.pr).toBeUndefined();
    expect(forgotten.events).toEqual([{ kind: 'pr-closed', number: 950, at: expect.any(String) }]);
    expect((await getRequest(n))?.pr).toBe(951);
  });

  it('an approved one whose work ends without its PR: done as completed, declined as discarded', async () => {
    const done = await approvedRequest({ work: workOf(1) });
    const declined = await approvedRequest({ work: workOf(2) });
    at(1, 'done');
    at(2, 'discarded');

    await syncRequestProgress();

    expect((await getRequest(done))?.status).toBe('done');
    expect((await getRequest(declined))?.status).toBe('declined');
  });

  it("when the team's work ends, tells the person how: solved, or not for now", async () => {
    const solved = await approvedRequest({ status: 'big', work: workOf(61) });
    const declined = await approvedRequest({ status: 'big', work: workOf(62) });
    const open = await approvedRequest({ status: 'big', work: workOf(63) });
    at(61, 'done');
    at(62, 'discarded');
    at(63, 'new');

    await syncRequestProgress();

    expect(await getRequest(solved)).toMatchObject({
      status: 'resolved',
      messages: expect.arrayContaining([expect.objectContaining({ text: RESOLVED_REPLY })]),
    });
    expect(await getRequest(declined)).toMatchObject({
      status: 'declined',
      messages: expect.arrayContaining([expect.objectContaining({ text: DECLINED_REPLY })]),
    });
    expect((await getRequest(open))?.status).toBe('big');
    expect(sendMail.mock.calls.map((c) => (c as unknown as [{ subject: string }])[0].subject).sort()).toEqual([
      'Resuelto: Total en negrita en Gestionar pedidos',
      'Revisamos tu pedido: Total en negrita en Gestionar pedidos',
    ]);
  });

  it('closed from the tablero with a reason, the person gets those same words, in the portal and by mail', async () => {
    const n = await approvedRequest({ pr: 950 });
    const other = await approvedRequest({ work: workOf(902) });
    const text = 'Ya lo cubre el reporte de ventas.\n\nLo vemos en el próximo ciclo.';

    const noted = await noteClosing(REPO, { work: 'l-901', pr: 950 }, text, 'oskr814');
    const none = [await noteClosing(REPO, { pr: 999 }, 'x', 'oskr814'), await noteClosing('acme/otro', { work: 'l-901' }, 'x', 'oskr814')];
    at(901, 'discarded', [{ pr: 950, state: 'closed' }]);
    await syncRequestProgress();
    await syncRequestProgress();
    await noteClosing(REPO, { work: 'l-902' }, 'x', 'oskr814');
    await dropCloseNote(other);

    const reply = closedReply('declined', text);
    expect([noted, ...none]).toEqual([n, null, null]);
    expect(await getRequest(n)).toMatchObject({
      status: 'declined',
      messages: expect.arrayContaining([expect.objectContaining({ from: 'ronin', text: reply })]),
    });
    expect(reply).toContain('decidió no hacerlo por ahora:\n\nYa lo cubre');
    const [mail] = sendMail.mock.calls.at(-1) as unknown as [{ text: string; html: string }];
    expect(mail.text).toContain(text);
    expect(mail.html).toContain('Lo vemos en el próximo ciclo.');
    // A note taken back leaves nothing.
    expect((await getRequest(other))?.closeNote).toBeUndefined();
  });

  it('a request that changed while the pass read its work is left alone: no close, no mail (#402)', async () => {
    const n = await approvedRequest({ status: 'big' });
    at(901, 'discarded');
    // Handed back to ronin for its prototype, its work unlinked, while the pass read it.
    requestWorkProgress.mockImplementationOnce(async (_db, work) => {
      await updateRequest(n, (x) => {
        x.status = 'minor';
        delete x.work;
      });
      return model.get(work.id)!;
    });

    await syncRequestProgress();

    const r = (await getRequest(n))!;
    expect(r.status).toBe('minor');
    expect(r.messages.map((m) => m.text)).not.toContain(DECLINED_REPLY);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("a PR found for a request cancelled meanwhile doesn't touch it (#402)", async () => {
    const n = await approvedRequest();
    at(901, 'in_review', [{ pr: 950, state: 'open' }]);
    requestWorkProgress.mockImplementationOnce(async (_db, work) => {
      await updateRequest(n, (x) => {
        x.status = 'cancelled';
      });
      return model.get(work.id)!;
    });

    await syncRequestProgress();

    expect((await getRequest(n))?.pr).toBeUndefined();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('leaves other repos alone, and a request whose issue was made on GitHub before #838', async () => {
    await approvedRequest({ repo: 'contoso/contoso', work: workOf(5) });
    const old = await approvedRequest({ status: 'big', work: undefined, issue: { number: 7, url: 'u' } });

    await syncRequestProgress();

    expect(requestWorkProgress.mock.calls.map(([, work]) => work.id)).not.toContain('w5');
    expect((await getRequest(old))?.status).toBe('big');
    expect(await followedRepos()).toContain('contoso/contoso');
  });
});
