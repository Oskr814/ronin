import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Meeting } from '@domains/meetings/types.js';
import type { RunLine, RunSummary } from '@platform/agents/run-record.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';

// ronin's runs and what it proposed out of a meeting, read from the chat
// (#1146): only what who wrote sees, with no credential in it. Invented data.

const REPO = 'northwind/shoppingcart';
const HIDDEN = 'contoso/payroll';

const kept = vi.hoisted(() => ({ runs: [] as unknown[], lines: [] as unknown[], meetings: [] as unknown[] }));

vi.mock('node:fs', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:fs')>()), existsSync: () => true }));
vi.mock('@platform/agents/runs.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/agents/runs.js')>()),
  listRuns: async () => kept.runs,
  runPath: (id: string) => `/runs/${id}.jsonl`,
  readRunLines: () => kept.lines,
}));
vi.mock('@domains/meetings/meetings.js', () => ({
  listMeetings: async () => kept.meetings,
  getMeeting: async (n: number) => (kept.meetings as Meeting[]).find((m) => m.number === n),
}));
vi.mock('@apps/api/dashboard/items/list.js', () => ({ itemRunKeys: (id: string) => [id] }));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemRef: async (_access: unknown, id: string) => {
    if (id === `${REPO}#12`) return { entry: { productRepo: REPO }, ref: { kind: 'issue', number: 12, pr: 27 }, gh: undefined };
    if (id === `${REPO}#27`) return { entry: { productRepo: REPO }, ref: { kind: 'pr', number: 27, issue: 12 }, gh: undefined };

    return null;
  },
}));

const { ITEM_NOT_SEEN, MEETING_NOT_SEEN, readMeeting, readRuns, RUN_NOT_SEEN, WHICH_ITEM } = await import('../actions/records.js');

const person = { access: { admin: false, repos: [{ repo: REPO }] }, session: { login: 'persona' } } as unknown as Person;

const run = (runId: string, over: Partial<RunSummary>): RunSummary => ({
  runId,
  repo: REPO,
  taskType: 'implement',
  label: runId,
  account: '',
  worktree: '',
  startedAt: '2026-12-20T10:00:00Z',
  state: 'ok',
  steps: 1,
  ...over,
});

const step = (over: Partial<RunLine>): RunLine => ({ type: 'text', text: 'Leo el carrito', ...over });

type Result = { result: Record<string, any> };

describe('read.runs', () => {
  beforeEach(() => {
    kept.runs = [
      run('vieja', { issueNumber: 12 }),
      run('nueva', {
        prNumber: 27,
        taskType: 'fix-ci',
        startedAt: '2026-12-21T10:00:00Z',
        durationMs: 180_000,
        state: 'error',
        error: 'falló con token=abcdef123456',
      }),
      run('ajena', { issueNumber: 40, startedAt: '2026-12-22T10:00:00Z' }),
      run('oculta', { repo: HIDDEN, issueNumber: 12, startedAt: '2026-12-22T10:00:00Z' }),
    ];
    kept.lines = [
      { type: 'run_start' },
      step({}),
      step({ type: 'tool', name: 'Bash', summary: '$ psql postgres://app:clave-larga@db/tienda' }),
      step({ type: 'tool_error', text: 'no conecta' }),
      { type: 'run_end' },
    ];
  });

  it('gives the runs of an issue and of its pull request, the last first with the end of its log, from either page', async () => {
    // Act
    const fromIssue = (await readRuns(person, `${REPO}#12`)) as Result;
    const fromPr = (await readRuns(person, `${REPO}#27`)) as Result;

    // Assert
    expect(fromIssue.result.runs.map((r: { run: string }) => r.run)).toEqual(['nueva', 'vieja']);
    expect(fromPr.result.runs).toEqual(fromIssue.result.runs);
    expect(fromIssue.result.runs[0]).toMatchObject({ task: 'fix-ci', state: 'error', minutes: 3 });
    expect(fromIssue.result.log.run).toBe('nueva');
    expect(fromIssue.result.log.text.split('\n')).toEqual(['Leo el carrito', '$ psql postgres://app:[oculto]@db/tienda', '[error] no conecta']);
    expect(JSON.stringify(fromIssue)).not.toMatch(/abcdef123456|clave-larga/);
  });

  it('gives the log of the run it names, only when it is of that issue', async () => {
    // Act
    const old = (await readRuns(person, `${REPO}#12`, 'vieja')) as Result;
    const other = await readRuns(person, `${REPO}#12`, 'ajena');

    // Assert
    expect(old.result.log.run).toBe('vieja');
    expect(other).toEqual({ why: RUN_NOT_SEEN });
  });

  it('keeps the end of a long log', async () => {
    // Arrange
    kept.lines = [...Array.from({ length: 40 }, () => step({ text: 'x'.repeat(1_000) })), step({ text: 'Terminé' })];

    // Act
    const read = (await readRuns(person, `${REPO}#12`)) as Result;

    // Assert
    expect(read.result.log.text.length).toBeLessThan(12_100);
    expect(read.result.log.text.startsWith('[…principio recortado]')).toBe(true);
    expect(read.result.log.text.endsWith('Terminé')).toBe(true);
  });

  it('says why when the person does not see the item, or the conversation is of none', async () => {
    // Act
    const hidden = await readRuns(person, `${HIDDEN}#12`);
    const workspace = await readRuns(person, 'workspace:1');

    // Assert
    expect(hidden).toEqual({ why: ITEM_NOT_SEEN });
    expect(workspace).toEqual({ why: WHICH_ITEM });
  });
});

describe('read.meeting', () => {
  const issue = (id: string, title: string) => ({ id, title, body: 'Qué hacer', why: 'Lo pidió el equipo', cites: [1] });
  const meeting = (number: number, over: object) => ({
    number,
    repo: REPO,
    title: `Reunión ${number}`,
    status: 'review',
    createdAt: '2026-12-20T10:00:00Z',
    ...over,
  });

  beforeEach(() => {
    kept.meetings = [
      meeting(3, {
        proposals: {
          summary: 'Se habló del carrito',
          projects: [{ id: 'p1', name: 'Cupones', description: 'Descuentos', why: 'Es grande', cites: [], issues: [issue('i2', 'Guardar el cupón')] }],
          issues: [issue('i1', 'Mostrar el envío')],
          comments: [{ id: 'c1', issue: 12, issueTitle: 'Carrito', body: 'También en el teléfono', why: 'Se dijo', cites: [] }],
          discarded: [{ topic: 'El logo', why: 'Sin decisión', cites: [] }],
          at: '2026-12-20T11:00:00Z',
        },
        results: { i1: { ok: true, url: 'https://example.test/41', by: 'persona', at: '' }, c1: { ok: false, error: 'issue cerrado', by: 'persona', at: '' } },
      }),
      meeting(4, { repo: HIDDEN }),
      meeting(5, { status: 'pending' }),
    ];
  });

  it('gives what was proposed and what was made of it', async () => {
    // Act
    const read = (await readMeeting(person, 'r-3')) as Result;

    // Assert
    expect(read.result).toMatchObject({
      meeting: 'R-3',
      summary: 'Se habló del carrito',
      projects: [{ name: 'Cupones', issues: [{ title: 'Guardar el cupón' }] }],
      issues: [{ title: 'Mostrar el envío', created: 'https://example.test/41' }],
      comments: [{ issue: 12, failed: 'issue cerrado' }],
      discarded: [{ topic: 'El logo' }],
    });
  });

  it('lists the ones of the repositories the person sees, the last first', async () => {
    // Act
    const read = (await readMeeting(person)) as Result;

    // Assert
    expect(read.result.meetings.map((m: { meeting: string }) => m.meeting)).toEqual(['R-5', 'R-3']);
  });

  it("refuses one of a repository the person doesn't see, as one that isn't there", async () => {
    // Act
    const hidden = await readMeeting(person, 'R-4');
    const missing = await readMeeting(person, 'R-99');

    // Assert
    expect(hidden).toEqual({ why: MEETING_NOT_SEEN });
    expect(missing).toEqual(hidden);
  });
});
