import { beforeEach, describe, expect, it, vi } from 'vitest';

const runs = vi.fn();
const read = vi.fn();
const ref = vi.fn();
const part = vi.fn();
vi.mock('@domains/access/visible.js', () => ({ visibleRuns: () => runs() }));
vi.mock('@platform/agents/runs.js', () => ({ itemKey: (run: { key: string }) => run.key }));
vi.mock('@platform/agents/run-changes-store.js', () => ({ readRunChanges: (_db: unknown, ids: string[], seen?: string) => read(ids, seen) }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('../service.js', () => ({ itemRef: () => ref() }));
vi.mock('../detail.js', () => ({ sliceOfIssue: () => part() }));
vi.mock('../list.js', () => ({ itemRunKeys: (id: string) => [id] }));

const { runFilesOf } = await import('../run-files.js');

// Which run's changes an item's page shows (#1345). Invented data.
const ACCESS = {} as never;
const ID = 'northwind/shoppingcart#12';
const run = (runId: string, over: object = {}) => ({
  runId,
  key: ID,
  taskType: 'implement-slice',
  state: 'running',
  startedAt: `2026-12-23T10:0${runId}:00Z`,
  ...over,
});

beforeEach(() => {
  ref.mockReset().mockResolvedValue({ entry: { productRepo: 'northwind/shoppingcart' }, ref: { kind: 'issue', number: 12 }, gh: {} });
  part.mockReset().mockReturnValue(null);
  read.mockReset().mockImplementation(async (ids: string[]) => (ids.length ? { runId: ids[0], version: 'a', commits: 0, agoMs: 0, files: [] } : null));
});

describe("the files of an item's run going on", () => {
  it("asks for the item's that go on, the newest first", async () => {
    // Arrange
    runs.mockResolvedValue([run('1'), run('2'), run('3', { state: 'ok' }), run('4', { key: 'northwind/shoppingcart#9' })]);

    // Act
    const view = await runFilesOf(ACCESS, ID, 'z');

    // Assert
    expect(read).toHaveBeenCalledWith(['2', '1'], 'z');
    expect(view?.run).toEqual({ runId: '2', taskType: 'implement-slice' });
  });

  it("shows a part's page only its own", async () => {
    // Arrange
    part.mockReturnValue({ work: { id: ID }, slice: { index: 1 } });
    runs.mockResolvedValue([run('1', { sliceIndex: 1 }), run('2', { sliceIndex: 0 })]);

    // Act
    await runFilesOf(ACCESS, 'northwind/shoppingcart#13');

    // Assert
    expect(read).toHaveBeenCalledWith(['1'], undefined);
  });

  it('has nothing without a run, nor for an item the person does not see', async () => {
    // Arrange
    runs.mockResolvedValue([]);

    // Act
    const none = await runFilesOf(ACCESS, ID);
    ref.mockResolvedValue(null);
    const hidden = await runFilesOf(ACCESS, ID);

    // Assert
    expect(none).toEqual({ run: null });
    expect(hidden).toBeNull();
  });
});
