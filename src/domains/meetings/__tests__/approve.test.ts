import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { NOT_CONNECTED } from '@platform/integrations/registry/code-of.js';

// The locks and the runs are in the database (#831).
useTestDb(['locks', 'lock_waits', 'runs', 'meetings']);

// GitHub Issues is the fake tracker, written as the person's account
// (personIdentity); Linear and its queue are stand-ins: what's checked is
// what gets created, with what, by whom, and that nothing is created twice.
const VALERIA = { id: '31', login: 'valeria' };
let issues = new FakeIssues();
let accounts = new Map<string, IdentityRef>();
vi.mock('@platform/integrations/registry/numbered-issues.js', () => ({
  numberedIssues: async (repo: string) => ({ issues, project: { repo }, ref: (n: number) => issues.workRef({ repo }, n) }),
}));
vi.mock('@platform/integrations/registry/code-of.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/integrations/registry/code-of.js')>()),
  codeOf: async () => ({}),
  personIdentity: async (login: string) => {
    const account = accounts.get(login);
    if (!account) throw new IntegrationError('unauthorized', NOT_CONNECTED);

    return account;
  },
}));
const createProject = vi.fn();
const teamContext = vi.fn();
vi.mock('@platform/linear/linear-api.js', () => ({
  linearKey: (e: RepoEntry) => (e.linear ? 'lin_key' : null),
  teamContext: () => teamContext(),
  createProject: (...args: unknown[]) => createProject(...args),
}));
const queueLinearAssignment = vi.fn();
const applyLinearSoon = vi.fn();
vi.mock('@platform/linear/linear-assign.js', () => ({
  queueLinearAssignment: (...args: unknown[]) => queueLinearAssignment(...args),
  applyLinearSoon: (...args: unknown[]) => applyLinearSoon(...args),
}));

const { createMeeting, getMeeting, updateMeeting } = await import('../meetings.js');
const { extractPasted } = await import('../extract.js');
const { approveMeeting, discardMeeting, origin } = await import('../approve.js');

const SC = 'northwind/shoppingcart';
const ENTRY = { productRepo: SC, productRepoPath: '/tmp/sc', linear: { apiKeyEnv: 'X' } } as unknown as RepoEntry;
const SESSION = { login: 'valeria', token: 'gho_v' };
const CTX = {
  team: 'ENG',
  teamId: 't1',
  projects: [{ id: 'p-seg', name: 'Mejoras del checkout', status: 'In Progress', statusType: 'started' }],
  cycles: [
    { id: 'c17', number: 17, startsAt: '2026-10-12', endsAt: '2026-10-19', current: true },
    { id: 'c18', number: 18, startsAt: '2026-10-19', endsAt: '2026-10-26', current: false },
  ],
  people: [{ id: 'u-ana', name: 'Ana Pérez' }],
};
const issue = (id: string, title: string, extra = {}) => ({ id, title, body: `## Qué\n${title}`, why: '', cites: [1], ...extra });

async function meeting() {
  const m = await createMeeting({
    repo: SC,
    by: 'Oskr814',
    title: 'Seguimiento',
    at: '2026-10-16T21:00:00.000Z',
    notes: extractPasted('Devoluciones de mayoristas, con nota de crédito en el ERP, y un reporte para bodega.'),
  });
  await updateMeeting(m.number, (x) => {
    x.status = 'review';
    x.proposals = {
      summary: '',
      at: '',
      projects: [
        {
          id: 'p1',
          name: 'Devoluciones',
          description: 'Registrar devoluciones.',
          why: '',
          cites: [1],
          lead: 'Ana Pérez',
          issues: [issue('p1-1', 'Modelo de devolución', { cycle: 'current' }), issue('p1-2', 'Pantalla de devolución')],
        },
      ],
      issues: [issue('i1', 'Exportar pedidos', { project: 'Mejoras del checkout', cycle: 'next' })],
      comments: [{ id: 'c1', issue: 915, issueTitle: 'Buscar sin tilde', body: 'Prioridad acordada.', why: '', cites: [1], cycle: 'next' }],
      discarded: [],
    };
  });
  return m.number;
}

// The repo's issues up to #929, #915 among them: the next one is #930.
function tracker(): ExternalRef {
  issues = new FakeIssues();
  let issue915: ExternalRef | undefined;
  for (let number = 1; number < 930; number++) {
    const ref = issues.world.createWork({ title: `#${number}` });
    if (number === 915) issue915 = ref;
  }

  return issue915!;
}

// What the person created in GitHub Issues from #930 on: title, body and author.
async function createdIssues(): Promise<Array<{ title: string; body: string; by: IdentityRef | null }>> {
  const works = [];
  for (let number = 930; ; number++) {
    const ref = issues.workRef({ repo: SC }, number);
    const work = await issues.get(ref).catch(() => null);
    if (!work) return works;

    works.push({ title: work.title, body: work.body, by: issues.world.createdBy(ref) });
  }
}

let issue915: ExternalRef;
beforeEach(async () => {
  await rm(config.meetings.dataDir, { recursive: true, force: true });
  vi.clearAllMocks();
  issue915 = tracker();
  accounts = new Map([['valeria', VALERIA]]);
  teamContext.mockResolvedValue(CTX);
  createProject.mockResolvedValue({ id: 'p-new', url: 'https://linear.app/x/project/p-new' });
  queueLinearAssignment.mockResolvedValue(undefined);
});

describe('approveMeeting', () => {
  it('creates what was chosen, with the edits, as the person, and its Linear project and cycles', async () => {
    const n = await meeting();
    const out = await approveMeeting(ENTRY, n, SESSION, [
      { id: 'p1', title: 'Devoluciones mayoristas', lead: 'Ana Pérez' },
      { id: 'p1-1' },
      { id: 'i1', title: 'Exportar a Excel la lista de pedidos', cycle: '' },
      { id: 'c1', body: 'Se acordó darle prioridad.' },
    ]);
    expect(out).toEqual({ created: 4, failed: 0, status: 'done' });
    const footer = origin((await getMeeting(n))!, 'valeria');
    expect(footer).toContain('De la reunión R-1, "Seguimiento" (16 de octubre de 2026): lo propuso ronin y lo aprobó valeria en el tablero.');
    expect(createProject).toHaveBeenCalledWith('lin_key', {
      name: 'Devoluciones mayoristas',
      description: 'Registrar devoluciones.',
      content: `Registrar devoluciones.\n\n${footer}`,
      teamId: 't1',
      leadId: 'u-ana',
    });
    expect(await createdIssues()).toEqual([
      { title: 'Modelo de devolución', body: `## Qué\nModelo de devolución\n\n${footer}`, by: VALERIA },
      { title: 'Exportar a Excel la lista de pedidos', body: `## Qué\nExportar pedidos\n\n${footer}`, by: VALERIA },
    ]);
    expect(issues.world.comments(issue915)).toEqual([expect.objectContaining({ body: `Se acordó darle prioridad.\n\n${footer}`, author: VALERIA })]);
    expect(queueLinearAssignment.mock.calls).toEqual([
      [{ number: 930, projectId: 'p-new', cycleId: 'c17' }],
      // The person took the cycle off; the project stays.
      [{ number: 931, projectId: 'p-seg' }],
      [{ number: 915, cycleId: 'c18' }],
    ]);
    expect(applyLinearSoon).toHaveBeenCalledWith(ENTRY);
    const after = (await getMeeting(n))!;
    expect(after.status).toBe('done');
    expect(after.results).toMatchObject({
      p1: { ok: true, url: 'https://linear.app/x/project/p-new', projectId: 'p-new', by: 'valeria' },
      'p1-1': { ok: true, number: 930 },
      i1: { ok: true, number: 931 },
      c1: { ok: true, number: 915 },
    });
    expect(after.results).not.toHaveProperty('p1-2');
    expect(after.events.at(-1)).toMatchObject({ kind: 'approved', by: 'valeria', created: 4, failed: 0 });
  });

  it('keeps what failed to try again, and never creates twice what was created', async () => {
    const n = await meeting();
    const createAs = issues.createAs.bind(issues);
    vi.spyOn(issues, 'createAs').mockImplementationOnce(createAs).mockRejectedValueOnce(new Error('GitHub respondió 502.'));
    const first = await approveMeeting(ENTRY, n, SESSION, [{ id: 'p1' }, { id: 'p1-1' }, { id: 'p1-2' }]);
    expect(first).toEqual({ created: 2, failed: 1, status: 'review' });
    expect((await getMeeting(n))!.results!['p1-2']).toMatchObject({ ok: false, error: 'GitHub respondió 502.' });
    createProject.mockClear();

    // Again: only the one that failed; its project, already made, isn't chosen again.
    const second = await approveMeeting(ENTRY, n, SESSION, [{ id: 'p1-1' }, { id: 'p1-2' }]);

    expect(second).toEqual({ created: 1, failed: 0, status: 'done' });
    expect(createProject).not.toHaveBeenCalled();
    expect((await createdIssues()).map((i) => i.title)).toEqual(['Modelo de devolución', 'Pantalla de devolución']);
    expect(queueLinearAssignment).toHaveBeenLastCalledWith({ number: 931, projectId: 'p-new' });
  });

  it("says why it can't, before creating anything", async () => {
    const n = await meeting();
    await expect(approveMeeting(ENTRY, n, SESSION, [{ id: 'p1-1' }])).rejects.toThrow('Los issues de "Devoluciones" van dentro del proyecto: márcalo también.');
    await expect(approveMeeting(ENTRY, n, SESSION, [{ id: 'zz' }])).rejects.toThrow('ya no existe');
    await expect(approveMeeting(ENTRY, n, SESSION, [])).rejects.toThrow('Marca al menos una');
    await expect(approveMeeting(ENTRY, n, SESSION, [{ id: 'i1', title: '  ' }])).rejects.toThrow('Un título quedó vacío');
    await expect(approveMeeting(ENTRY, n, SESSION, [{ id: 'i1', cycle: 'ayer' }])).rejects.toThrow('Un ciclo no se entiende');
    await updateMeeting(n, (m) => {
      m.status = 'done';
    });
    await expect(approveMeeting(ENTRY, n, SESSION, [{ id: 'i1' }])).rejects.toMatchObject({ status: 409 });
    expect(await createdIssues()).toEqual([]);
  });

  it('stops when GitHub no longer takes the account, keeping what was done', async () => {
    const n = await meeting();
    issues.failures.failNext('commentAs', new IntegrationError('unauthorized', 'Tu cuenta de GitHub venció.'));
    await expect(approveMeeting(ENTRY, n, SESSION, [{ id: 'i1' }, { id: 'c1' }])).rejects.toMatchObject({ code: 'unauthorized' });
    const after = (await getMeeting(n))!;
    expect(after.status).toBe('review');
    expect(after.results).toEqual({ i1: expect.objectContaining({ ok: true }) });
  });

  it('without an account of the person, creates nothing and asks to connect it', async () => {
    const n = await meeting();
    accounts.clear();

    await expect(approveMeeting(ENTRY, n, SESSION, [{ id: 'i1' }, { id: 'c1' }])).rejects.toThrow(NOT_CONNECTED);

    expect((await getMeeting(n))!.results ?? {}).toEqual({});
    expect(await createdIssues()).toEqual([]);
  });

  it('without Linear, creates the issues and no project', async () => {
    const n = await meeting();
    const out = await approveMeeting({ ...ENTRY, linear: undefined } as RepoEntry, n, SESSION, [{ id: 'p1' }, { id: 'c1' }]);
    expect(out).toEqual({ created: 1, failed: 1, status: 'review' });
    expect((await getMeeting(n))!.results!.p1).toMatchObject({ ok: false, error: 'El repositorio no usa Linear: no se pueden crear proyectos.' });
    expect(queueLinearAssignment).not.toHaveBeenCalled();
  });

  it("with a Linear team that doesn't have the repo's issues (#998), creates the issues in GitHub and no project", async () => {
    const n = await meeting();
    teamContext.mockResolvedValue(null);

    const out = await approveMeeting(ENTRY, n, SESSION, [{ id: 'p1' }, { id: 'c1' }]);

    expect(out).toEqual({ created: 1, failed: 1, status: 'review' });
    expect((await getMeeting(n))!.results!.p1).toMatchObject({ ok: false, error: 'El repositorio no usa Linear: no se pueden crear proyectos.' });
    expect(issues.world.comments(issue915)).toEqual([expect.objectContaining({ author: VALERIA })]);
    expect(createProject).not.toHaveBeenCalled();
    expect(queueLinearAssignment).not.toHaveBeenCalled();
  });
});

describe('discardMeeting', () => {
  it('sets aside a meeting under review, once', async () => {
    const n = await meeting();
    await discardMeeting(n, 'valeria');
    expect((await getMeeting(n))!).toMatchObject({
      status: 'discarded',
      events: expect.arrayContaining([expect.objectContaining({ kind: 'discarded', by: 'valeria' })]),
    });
    await expect(discardMeeting(n, 'valeria')).rejects.toThrow('ya no se puede descartar');
  });
});
