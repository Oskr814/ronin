import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The locks and the runs are in the database (#831).
useTestDb(['locks', 'lock_waits', 'runs', 'meetings']);

// A meeting approved when the workspace's issues are in Linear (#501, B7f):
// all of it goes there through the issues contract, against the fake as
// Linear (with its projects and cycles). GitHub Issues as the person
// isn't touched.
const asUser = { numberedIssues: vi.fn() };
vi.mock('@platform/integrations/registry/numbered-issues.js', () => ({ numberedIssues: (...args: unknown[]) => asUser.numberedIssues(...args) }));
const tracker = vi.hoisted(() => ({ issues: null as unknown }));
vi.mock('@domains/model/tracker-work.js', () => ({
  otherTracker: async () => ({ db: null, connectionId: 'conn-linear', issues: tracker.issues }),
}));

const { createMeeting, getMeeting, updateMeeting } = await import('../meetings.js');
const { extractPasted } = await import('../extract.js');
const { approveMeeting, origin } = await import('../approve.js');

const SC = 'northwind/shoppingcart';
const ENTRY = { productRepo: SC, productRepoPath: '/tmp/sc' } as unknown as RepoEntry;
const SESSION = { login: 'valeria', token: 'gho_v' };

describe('approveMeeting, with the issues in Linear', () => {
  let fake: FakeIssues;
  let open: { ref: { connectionId: string; kind: string; id: string }; key: string };

  beforeEach(async () => {
    await rm(config.meetings.dataDir, { recursive: true, force: true });
    vi.clearAllMocks();
    fake = new FakeIssues({
      connectionId: 'conn-linear',
      capabilities: { planning: true },
      planning: {
        projects: [{ id: 'p-seg', name: 'Mejoras del checkout', status: 'In Progress', statusType: 'started' }],
        cycles: [
          { id: 'c17', number: 17, startsAt: '2026-11-09', endsAt: '2026-11-23', current: true },
          { id: 'c18', number: 18, startsAt: '2026-11-23', endsAt: '2026-12-07', current: false },
        ],
        people: [{ id: 'u-ana', name: 'Ana Pérez' }],
      },
    });
    tracker.issues = fake;
    const ref = fake.world.createWork({ title: 'Buscar sin tilde' });
    open = { ref, key: (await fake.get(ref)).key };
  });

  async function meeting() {
    const m = await createMeeting({
      repo: SC,
      by: 'Oskr814',
      title: 'Seguimiento',
      at: '2026-11-16T21:00:00.000Z',
      notes: extractPasted('Devoluciones de mayoristas, con nota de crédito, y la búsqueda sin tilde para la bodega.'),
    });
    const issue = (id: string, title: string, extra = {}) => ({ id, title, body: `## Qué\n${title}`, why: '', cites: [1], ...extra });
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
            issues: [issue('p1-1', 'Modelo de devolución', { cycle: 'current' })],
          },
        ],
        issues: [issue('i1', 'Exportar pedidos', { project: 'Mejoras del checkout', cycle: 'next' })],
        comments: [{ id: 'c1', issue: open.key, issueTitle: 'Buscar sin tilde', body: 'Prioridad acordada.', why: '', cites: [1], cycle: 'next' }],
        discarded: [],
      };
    });
    return m.number;
  }

  it('creates the project, the issues in their project and cycle, and the comment, by the connection, once each', async () => {
    const n = await meeting();
    const chosen = [{ id: 'p1' }, { id: 'p1-1' }, { id: 'i1' }, { id: 'c1' }];

    const out = await approveMeeting(ENTRY, n, SESSION, chosen);
    await updateMeeting(n, (m) => {
      m.status = 'review';
      m.results = {};
    });
    await approveMeeting(ENTRY, n, SESSION, chosen);

    expect(out).toEqual({ created: 4, failed: 0, status: 'done' });
    const footer = origin((await getMeeting(n))!, 'valeria');
    const project = [...fake.plan.made.values()];
    expect(project).toEqual([
      expect.objectContaining({
        name: 'Devoluciones',
        description: 'Registrar devoluciones.',
        lead: 'Ana Pérez',
        content: `Registrar devoluciones.\n\n${footer}`,
      }),
    ]);
    const results = (await getMeeting(n))!.results! as Record<string, { key?: string }>;
    const made = await fake.openWorks();
    const byKey = (key?: string) => made.find((w) => w.key === key)!;
    const modelo = byKey(results['p1-1']!.key);
    const exportar = byKey(results.i1!.key);
    expect(made).toHaveLength(3);
    expect(modelo.body).toBe(`## Qué\nModelo de devolución\n\n${footer}`);
    expect(fake.world.planned(modelo.ref)).toEqual({ projectId: project[0]!.id, cycleId: 'c17' });
    expect(fake.world.planned(exportar.ref)).toEqual({ projectId: 'p-seg', cycleId: 'c18' });
    expect(fake.world.comments(open.ref).map((c) => c.body)).toEqual([expect.stringContaining(`Prioridad acordada.\n\n${footer}`)]);
    expect(fake.world.planned(open.ref)).toEqual({ cycleId: 'c18' });
    expect(results.c1).toMatchObject({ ok: true, key: open.key });
    expect(asUser.numberedIssues).not.toHaveBeenCalled();
  });

  it('assigns each issue to who was proposed or chosen, and creates none for someone who left the team (#1146)', async () => {
    // Arrange
    const n = await meeting();
    await updateMeeting(n, (m) => {
      m.proposals!.issues[0]!.assignee = 'Ana Pérez';
      m.proposals!.issues.push(
        { ...m.proposals!.issues[0]!, id: 'i2', title: 'Sin nadie' },
        { ...m.proposals!.issues[0]!, id: 'i3', title: 'De quien se fue' },
      );
    });

    // Act
    const out = await approveMeeting(ENTRY, n, SESSION, [{ id: 'i1' }, { id: 'i2', assignee: '' }, { id: 'i3', assignee: 'Luis Gómez' }]);

    // Assert
    const made = new Map((await fake.openWorks()).map((w) => [w.title, w.assignee?.id ?? null]));
    expect(out).toMatchObject({ created: 2, failed: 1 });
    expect([made.get('Exportar pedidos'), made.get('Sin nadie'), made.has('De quien se fue')]).toEqual(['u-ana', null, false]);
    expect((await getMeeting(n))!.results!.i3).toMatchObject({ ok: false, error: expect.stringContaining('ya no está en el equipo') });
  });

  it("says so when the issue to comment on isn't open anymore", async () => {
    const n = await meeting();
    fake.world.close(open.ref);

    const out = await approveMeeting(ENTRY, n, SESSION, [{ id: 'c1' }]);

    expect(out).toEqual({ created: 0, failed: 1, status: 'review' });
    expect((await getMeeting(n))!.results!.c1).toMatchObject({ ok: false, error: `${open.key} ya no está abierto.` });
  });
});
