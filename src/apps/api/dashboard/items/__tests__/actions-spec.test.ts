import { beforeEach, describe, expect, it, vi } from 'vitest';

// Closing an issue from the dashboard stops the spec it has going on: its
// help says so, and the spec goes before the reason and the close.
const done = vi.hoisted(() => [] as string[]);
const stopSpecOf = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock('@apps/api/dashboard/spec/stop.js', () => ({ stopSpecOf }));
vi.mock('@domains/model/writes.js', () => ({
  modelWrites: () => ({ close: async (target: unknown, how: string) => done.push(`close ${typeof target === 'number' ? target : 'ENG-12'} ${how}`) }),
}));
vi.mock('@platform/db/db.js', () => ({ getDb: () => null }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: (_entry: unknown, fn: () => unknown) => fn() }));

const { listActions, runAction } = await import('./listed.js');

const ENTRY = { productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/x' };
const SESSION = { login: 'ana-dev', token: 't' };
const MANAGED = { kind: 'issue' as const, number: 12 };
const UNMANAGED = { kind: 'issue' as const, number: 41 };
const WORK = { kind: 'work' as const, id: 'tienda/ENG-12', key: 'ENG-12', tracker: { connectionId: 'c-linear', kind: 'work' as const, id: 'ENG-12' } };
const spec = (issue: string, over: Record<string, unknown> = {}) => ({
  id: `sp-${issue}`,
  issue,
  requestedBy: 'ana-dev',
  working: false,
  prNumber: null,
  prState: null,
  drafted: true,
  ...over,
});
const gh = (specs: object[] = []) =>
  ({
    repo: ENTRY.productRepo,
    fetchedAt: '',
    blocks: {},
    previews: [],
    openIssues: [{ number: 41, title: '', url: '' }],
    prIssue: {},
    issues: [
      { number: 12, id: `${ENTRY.productRepo}#12`, key: `${ENTRY.productRepo}#12`, title: '', url: '', status: 'blocked', slices: [] },
      { id: WORK.id, key: WORK.key, title: '', url: '', status: 'blocked', slices: [] },
    ],
    prs: [],
    specs,
  }) as never;

const post = vi.fn(async () => {
  done.push('comment');

  return { url: 'https://example.test/issues/1#comment-1' };
});
const close = vi.fn(async (_login: string, _repo: string, number: number) => {
  done.push(`close ${number}`);

  return { url: `https://example.test/issues/${number}` };
});

const CLOSINGS = [
  { id: 'discard-work', ref: MANAGED, text: 'Ya no hace falta', then: ['stop', 'comment', 'close 12 discarded'] },
  { id: 'finish-work', ref: MANAGED, text: 'Ya no hace falta', then: ['stop', 'comment', 'close 12 done'] },
  { id: 'close-issue', ref: UNMANAGED, text: 'Ya no hace falta', then: ['stop', 'comment', 'close 41'] },
  { id: 'discard-work', ref: WORK, text: undefined, then: ['stop', 'close ENG-12 discarded'] },
  { id: 'finish-work', ref: WORK, text: undefined, then: ['stop', 'close ENG-12 done'] },
];

beforeEach(() => {
  done.length = 0;
  vi.clearAllMocks();
  stopSpecOf.mockImplementation(async () => void done.push('stop'));
});

describe('closing an issue with a spec under way', () => {
  it('says in the help that it stops the spec, and what happens to its pull request, only with one open', () => {
    // Arrange
    const helpOf = (ref: typeof MANAGED, id: string, specs: object[]) => listActions(ref, gh(specs), undefined, 'ana-dev').find((a) => a.id === id)!.help;
    const open = { prNumber: 212, prState: 'open' };

    // Act
    const without = [helpOf(MANAGED, 'discard-work', []), helpOf(UNMANAGED, 'close-issue', [])];
    const drafted = [helpOf(MANAGED, 'discard-work', [spec('12')]), helpOf(UNMANAGED, 'close-issue', [spec('41')])];
    const withPr = [helpOf(MANAGED, 'discard-work', [spec('12', open)]), helpOf(UNMANAGED, 'close-issue', [spec('41', open)])];

    // Assert
    for (const help of without) expect(help).not.toContain('spec');
    for (const help of drafted) expect(help).toContain('También detiene el spec en curso: borra el borrador');
    for (const help of withPr) expect(help).toContain('cierra su pull request #212 sin mergearlo');
  });

  it.each(CLOSINGS)('stops it first with $id on $ref.kind, then leaves the reason and closes', async ({ id, ref, text, then }) => {
    // Act
    await runAction(ENTRY, ref, gh(), undefined, SESSION, id, text, post, [], undefined, close);

    // Assert
    expect(stopSpecOf).toHaveBeenCalledExactlyOnceWith(ENTRY, ref, 'ana-dev');
    expect(done).toEqual(then);
  });

  it.each(CLOSINGS)('neither comments nor closes with $id on $ref.kind when the spec could not be stopped', async ({ id, ref, text }) => {
    // Arrange
    stopSpecOf.mockRejectedValueOnce(new Error('No se pudo detener el spec'));

    // Act
    const closing = runAction(ENTRY, ref, gh(), undefined, SESSION, id, text, post, [], undefined, close);

    // Assert
    await expect(closing).rejects.toThrow('No se pudo detener el spec');
    expect(done).toEqual([]);
  });
});
