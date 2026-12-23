import { beforeEach, describe, expect, it, vi } from 'vitest';

// Cancelar la corrida (#1192): the work paused first, and then its runs told to stop.
vi.mock('@platform/db/db.js', () => ({ getDb: () => null }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin-agent' } }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: (_entry: unknown, fn: () => unknown) => fn() }));
const h = vi.hoisted(() => ({ paused: null as unknown, fail: false, done: [] as unknown[][] }));
vi.mock('@domains/model/writes.js', () => ({
  modelWrites: () => ({
    paused: async () => h.paused,
    pause: async (...args: unknown[]) => void h.done.push(['pause', ...args]),
  }),
}));
vi.mock('@platform/agents/runs-store.js', () => ({
  askCancel: async (_db: unknown, ...args: unknown[]) => {
    if (h.fail) throw new Error('sin base');
    h.done.push(['cancel', ...args]);
  },
}));

const { listActions, runAction } = await import('../actions.js');

const REPO = 'northwind/shoppingcart';
const REF = { kind: 'issue' as const, number: 844 };
const person = { can: true, identity: null, ronin: null };
const gh = (work: Record<string, unknown> = {}) => ({
  repo: REPO,
  fetchedAt: '',
  blocks: {},
  previews: [],
  openIssues: [],
  prIssue: {},
  issues: [{ id: `${REPO}#844`, key: `${REPO}#844`, number: 844, title: '', url: '', status: 'in-progress' as const, slices: [], ...work }],
  prs: [],
});
const listed = (running: string[], work?: Record<string, unknown>) => listActions({ ref: REF, gh: gh(work), person, running });
const cancel = (text = '') =>
  runAction({ productRepo: REPO, productRepoPath: '/tmp/x' }, REF, listed(['r1', 'r2']), { login: 'persona', token: 't' }, { id: 'cancel-run', text });

beforeEach(() => Object.assign(h, { paused: null, fail: false, done: [] }));

describe('cancelling what runs for a work', () => {
  it('is offered while something runs, also on a paused work, and asks to confirm', () => {
    const none = listed([]);
    const going = listed(['r1']);
    const paused = listed(['r1'], { paused: { by: 'luis-dev', at: '' } });

    expect(none.map((a) => a.id)).not.toContain('cancel-run');
    expect(going.find((a) => a.id === 'cancel-run')).toMatchObject({ runs: ['r1'], confirm: true, place: 'menu', target: 844 });
    expect(paused.map((a) => a.id)).toEqual(expect.arrayContaining(['resume-work', 'cancel-run']));
  });

  it('pauses the work, with why, before it cuts the runs', async () => {
    await cancel(' va por otro camino ');

    expect(h.done).toEqual([
      ['pause', 844, 'persona', { reason: 'va por otro camino' }],
      ['cancel', ['r1', 'r2'], 'persona'],
    ]);
  });

  it('keeps the pause of a work somebody paused before', async () => {
    h.paused = { by: 'luis-dev', at: '2026-12-23T10:00:00Z', reason: 'espera un cambio a mano' };

    await cancel();

    expect(h.done).toEqual([['cancel', ['r1', 'r2'], 'persona']]);
  });

  it('says that the work stays paused when the run could not be told', async () => {
    h.fail = true;

    await expect(cancel()).rejects.toThrow('No se pudo cancelar la corrida de #844, que queda pausado');
  });
});
