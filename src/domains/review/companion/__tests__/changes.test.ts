import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reading } from '@platform/agents/workshop.js';
import { fakeRepo, openPr } from '@domains/review/__tests__/code-fake.js';

// The companion's changes (#898, part 6), with the workshop, git and the
// store in memory: what's committed, what the workshop says, what's told.
const state = { marks: null as { owner: string; base: string } | null, head: 'base0', free: true };
vi.mock('@platform/agents/workshop.js', () => ({
  workshopChanges: async () => state.marks,
  markWorkshopChanges: vi.fn(async (_dir: string, marks: typeof state.marks) => void (state.marks = marks)),
  whileWorkshopFree: async (_dir: string, fn: () => Promise<void>) => (state.free ? (await fn(), true) : false),
}));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepoPath: '/repos/shared' }) }));
vi.mock('@platform/git/live-checkout.js', () => ({ headSha: async () => state.head }));
vi.mock('@platform/git/workshop-commits.js', () => {
  class SendRefused extends Error {}
  class CommitRefused extends Error {
    constructor(readonly output: string) {
      super(`el hook del repositorio rechazó el commit: ${output.split('\n')[0]}`);
    }
  }
  return {
    SendRefused,
    CommitRefused,
    commitChange: vi.fn(async (_c: unknown, { paths }: { paths: string[] }) => (paths.length ? ((state.head = 'c1'), { sha: 'c1', files: paths }) : null)),
    dropEdits: vi.fn(async () => {}),
    discardCommits: vi.fn(async () => void (state.head = 'base0')),
    keepCommits: vi.fn(async () => 'c1'),
    sendCommits: vi.fn(async () => 'sent1'),
    undoCommit: vi.fn(async () => void (state.head = 'base0')),
  };
});
// PR 12 in the code integration (#970), at the head it's sent on top of.
const repo = fakeRepo();
repo.code.nextNumber = 12;
const pr = await openPr(repo, 'feature');
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => repo }));
vi.mock('@platform/host/host.js', () => ({ host: () => ({ exec: vi.fn(async () => ({ stdout: '' })) }) }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const pending: Array<{ id: string; askedBy: string; request: string; commitSha: string; subject: string }> = [];
vi.mock('../changes-store.js', () => ({
  finishChange: vi.fn(async () => {}),
  finishAction: vi.fn(async () => {}),
  closeChanges: vi.fn(async () => {}),
  undoneChange: vi.fn(async () => {}),
  pendingChanges: async () => pending,
}));

const { changeHandlers } = await import('../changes.js');
const store = await import('../changes-store.js');
const commits = await import('@platform/git/workshop-commits.js');

const reading = { dir: '/w/workshop-feature', user: { name: 'agent-1' } } as unknown as Reading;
const change = (request: string) => ({
  id: '1',
  repo: 'northwind/shoppingcart',
  pr: 12,
  headSha: 'aaa',
  path: null,
  from: null,
  to: null,
  quote: '',
  request,
  askedBy: 'ana-dev',
});
const asked: string[] = [];
// Each turn of the agent writes the next of `turns` (the first, the change;
// the rest, its fixes to a refused commit).
const handlers = (edit: string[], reply = 'Listo.\n\nCommit: Botón naranja', turns: string[][] = [edit]) =>
  changeHandlers({
    db: {} as never,
    repo: 'northwind/shoppingcart',
    pr: 12,
    branch: 'feature',
    reading,
    filesAt: async () => [],
    ask: async (text, onEdit) => {
      (turns[asked.length] ?? []).forEach(onEdit);
      asked.push(text);
      return { ok: true, reply };
    },
  });
const refuse = (output: string) => async () => {
  throw new commits.CommitRefused(output);
};

describe("a PR companion's changes", () => {
  beforeEach(() => {
    Object.assign(state, { marks: null, head: 'base0', free: true });
    pending.length = 0;
    asked.length = 0;
    vi.clearAllMocks();
  });

  it('commits what the agent wrote, and the workshop says it has changes', async () => {
    // Act
    const done = await handlers(['app.css']).change(change('El botón en naranja') as never);

    // Assert
    expect(done).toBe('done');
    expect(commits.commitChange).toHaveBeenCalledWith(expect.anything(), {
      paths: ['app.css'],
      subject: 'Botón naranja',
      body: '',
      branch: 'feature',
    });
    expect(store.finishChange).toHaveBeenCalledWith(expect.anything(), '1', expect.objectContaining({ status: 'done', commitSha: 'c1', reply: 'Listo.' }));
    expect(state.marks).toEqual({ owner: 'ana-dev', base: 'base0', pr: 12 });
  });

  it('gives the agent what the hook printed when it refuses the commit, and commits its fix too', async () => {
    // Arrange
    vi.mocked(commits.commitChange).mockImplementationOnce(refuse('mapper.ts 174:8 error Unsafe assignment'));

    // Act
    const done = await handlers([], undefined, [['app.css'], ['mapper.ts']]).change(change('El botón en naranja') as never);

    // Assert
    expect(done).toBe('done');
    expect(asked[1]).toContain('mapper.ts 174:8 error Unsafe assignment');
    expect(commits.commitChange).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ paths: ['app.css', 'mapper.ts'] }));
    expect(store.finishChange).toHaveBeenCalledWith(expect.anything(), '1', expect.objectContaining({ status: 'done' }));
  });

  it('fails with what the hook said once the agent could not fix it, and throws its edits away', async () => {
    // Arrange
    for (let i = 0; i < 3; i++) vi.mocked(commits.commitChange).mockImplementationOnce(refuse('Rama inválida'));

    // Act
    await handlers(['app.css']).change(change('El botón en naranja') as never);

    // Assert
    expect(asked).toHaveLength(3);
    expect(commits.dropEdits).toHaveBeenCalledWith(expect.anything(), ['app.css']);
    expect(store.finishChange).toHaveBeenCalledWith(expect.anything(), '1', {
      status: 'failed',
      error: 'el hook del repositorio rechazó el commit: Rama inválida',
    });
  });

  it('leaves the workshop free when the agent changed nothing, and waits while a run has it', async () => {
    // Act
    const nothing = await handlers([], 'Ya es naranja.').change(change('El botón en naranja') as never);
    state.free = false;
    const busy = await handlers(['app.css']).change(change('Otro') as never);

    // Assert
    expect(nothing).toBe('done');
    expect(store.finishChange).toHaveBeenCalledWith(expect.anything(), '1', expect.objectContaining({ status: 'nothing' }));
    expect(state.marks).toBeNull();
    expect(busy).toBe('busy');
    expect(store.finishChange).toHaveBeenLastCalledWith(expect.anything(), '1', { status: 'pending' });
  });

  it('sends them on top of the head, then frees the workshop', async () => {
    // Arrange
    state.marks = { owner: 'ana-dev', base: 'base0' };
    state.head = 'c1';
    pending.push({ id: '1', askedBy: 'ana-dev', request: 'Naranja', commitSha: 'c1', subject: 'Botón naranja' });

    // Act
    await handlers([]).action({ id: '9', action: 'send', message: 'Botón naranja', squash: true, intoSha: null, askedBy: 'ana-dev' } as never);

    // Assert
    expect(commits.sendCommits).toHaveBeenCalledWith(expect.anything(), {
      base: 'base0',
      head: pr.head,
      headRef: 'feature',
      squash: { message: 'Botón naranja' },
      into: null,
    });
    expect(store.closeChanges).toHaveBeenCalledWith(expect.anything(), 'northwind/shoppingcart', 12, 'sent');
    expect(store.finishAction).toHaveBeenCalledWith(expect.anything(), 'northwind/shoppingcart', 12, '9', { result: 'sent1' });
    expect(state.marks).toBeNull();
  });

  it("doesn't send them to a pull request that's no longer open, and leaves them as they are", async () => {
    // Arrange
    state.marks = { owner: 'ana-dev', base: 'base0' };
    pending.push({ id: '1', askedBy: 'ana-dev', request: 'Naranja', commitSha: 'c1', subject: 'Botón naranja' });
    const now = await repo.code.getChange(repo.change(12));
    vi.spyOn(repo.code, 'getChange').mockResolvedValueOnce({ ...now, state: 'closed' });

    // Act
    await handlers([]).action({ id: '9', action: 'send', message: null, squash: false, intoSha: null, askedBy: 'ana-dev' } as never);

    // Assert
    expect(commits.sendCommits).not.toHaveBeenCalled();
    expect(store.closeChanges).not.toHaveBeenCalled();
    expect(store.finishAction).toHaveBeenCalledWith(expect.anything(), 'northwind/shoppingcart', 12, '9', { error: 'el pull request ya no está abierto' });
    expect(state.marks).toEqual({ owner: 'ana-dev', base: 'base0' });
  });

  it('undoes only the last change, and only its owner', async () => {
    // Arrange
    state.marks = { owner: 'ana-dev', base: 'base0' };
    state.head = 'c1';
    pending.push({ id: '1', askedBy: 'ana-dev', request: 'Naranja', commitSha: 'c1', subject: 'Botón naranja' });

    // Act
    await handlers([]).action({ id: '8', action: 'undo', askedBy: 'luis-dev' } as never);
    await handlers([]).action({ id: '9', action: 'undo', askedBy: 'ana-dev' } as never);

    // Assert
    expect(store.finishAction).toHaveBeenCalledWith(expect.anything(), 'northwind/shoppingcart', 12, '8', { error: 'el último cambio es de otra persona' });
    expect(commits.undoCommit).toHaveBeenCalledTimes(1);
    expect(store.undoneChange).toHaveBeenCalledWith(expect.anything(), '1');
    expect(state.marks).toBeNull();
  });

  it('undoes the change it was asked for, never one made after (#1146)', async () => {
    // Arrange
    state.marks = { owner: 'ana-dev', base: 'base0' };
    state.head = 'c2';
    pending.push({ id: '1', askedBy: 'ana-dev', request: 'Naranja', commitSha: 'c1', subject: 'Botón naranja' });
    pending.push({ id: '2', askedBy: 'ana-dev', request: 'Azul', commitSha: 'c2', subject: 'Botón azul' });

    // Act
    await handlers([]).action({ id: '8', action: 'undo', message: '1', askedBy: 'ana-dev' } as never);
    const before = vi.mocked(commits.undoCommit).mock.calls.length;
    await handlers([]).action({ id: '9', action: 'undo', message: '2', askedBy: 'ana-dev' } as never);

    // Assert
    expect(before).toBe(0);
    expect(store.finishAction).toHaveBeenCalledWith(expect.anything(), 'northwind/shoppingcart', 12, '8', {
      error: 'hubo otro cambio después del que se pidió deshacer',
    });
    expect(store.undoneChange).toHaveBeenCalledExactlyOnceWith(expect.anything(), '2');
  });
});
