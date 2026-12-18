import { beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setDb } from '@platform/db/db.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { RunRecord } from '@platform/agents/run-record.js';
import { listRunsDb } from '@platform/agents/runs-store.js';
import { lastRunOf, listRuns } from '@platform/agents/runs.js';

// The index of the runs in Postgres (#235, stage 3.4): what RunRecord
// writes, and what the dashboard lists from it.
describe('the runs index', () => {
  const testDb = useTestDb(['runs']);
  let db: ReturnType<typeof testDb>;
  beforeEach(async () => {
    db = testDb();
    process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-runs-db-'));
  });

  const context = {
    repo: 'acme/product',
    taskType: 'implement-slice',
    label: 'issue #879',
    issueNumber: 879,
    sliceIndex: 1,
    sliceTitle: 'Validar stock',
    account: 'acme',
    worktree: '/w',
  };

  it('gets a row when the run starts and its end when it ends', async () => {
    const now = new Date();
    const record = RunRecord.start(context, now);
    record.step({ kind: 'tool', name: 'Bash', summary: '$ pnpm test' });
    await record.end('error', new Error('falló'), new Date(now.getTime() + 60_000));
    const [{ summary }] = await listRunsDb(db, [record.path.split('/').at(-2)!]);
    expect(summary).toMatchObject({
      runId: record.runId,
      issueNumber: 879,
      sliceIndex: 1,
      sliceTitle: 'Validar stock',
      state: 'error',
      error: 'falló',
      durationMs: 60_000,
      steps: 1,
      lastStep: '$ pnpm test',
    });
    expect(summary).not.toHaveProperty('prNumber');
  });

  // #501, B6b: the work it was for, on any tracker, in the row and in the file.
  it('keeps the work a run was for', async () => {
    const workspace = (await db.insertInto('workspaces').values({ slug: 'w', name: 'W', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    const work = (
      await db
        .insertInto('works')
        .values({ workspace_id: workspace, title: 'El total', origin: 'assigned', state: 'in_progress', options: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const record = RunRecord.start({ ...context, issueNumber: undefined, label: 'ENG-12', workId: work });
    await record.end('ok');

    const fromDb = (await listRuns(1)).find((r) => r.runId === record.runId);

    expect(fromDb).toMatchObject({ workId: work, label: 'ENG-12' });
    expect(fromDb).not.toHaveProperty('issueNumber');
    await db.deleteFrom('runs').execute();
    await db.deleteFrom('works').execute();
    await db.deleteFrom('workspaces').execute();
  });

  it('keeps a run paid by API apart (#421)', async () => {
    const api = RunRecord.start({ ...context, billing: 'api' });
    await api.end('ok');
    const plain = RunRecord.start(context);
    await plain.end('ok');
    const runs = await listRuns(1);
    expect(runs.find((r) => r.runId === api.runId)).toMatchObject({ billing: 'api' });
    expect(runs.find((r) => r.runId === plain.runId)).not.toHaveProperty('billing');
  });

  it('lists a run still going with its steps from the file, and catches up one whose end only the file has', async () => {
    const going = RunRecord.start(context);
    going.step({ kind: 'text', text: 'Arranco' });
    const ended = RunRecord.start({ ...context, issueNumber: 880 });
    await new Promise((r) => setTimeout(r, 50));
    // Its end, written to the file while the database was out.
    setDb(null);
    await ended.end('ok');
    setDb(db);

    const runs = await listRuns(1);
    expect(runs.find((r) => r.runId === going.runId)).toMatchObject({ state: 'running', steps: 1, lastStep: 'Arranco' });
    expect(runs.find((r) => r.runId === ended.runId)?.state).toBe('ok');
    const row = await db.selectFrom('runs').select('outcome').where('run_id', '=', ended.runId).executeTakeFirst();
    expect(row?.outcome).toBe('ok');
  });

  it("finds a work's last run of a type, cut when its process is gone or it's long past its time", async () => {
    // Arrange
    const now = new Date('2026-12-17T10:00:00Z');
    const plan = { ...context, taskType: 'plan', sliceIndex: undefined, sliceTitle: undefined };
    const of = { repo: 'acme/product', taskType: 'plan', workId: '999', issueNumber: 879 };
    await RunRecord.start({ ...plan }, new Date(now.getTime() - 60_000)).end('error');
    RunRecord.start(plan, now);
    RunRecord.start(context, new Date(now.getTime() + 60_000));
    await new Promise((r) => setTimeout(r, 50));

    // Act
    const going = await lastRunOf(db, of, now);
    const overdue = await lastRunOf(db, of, new Date(now.getTime() + 3 * 60 * 60_000));
    const other = await lastRunOf(db, { ...of, issueNumber: 880 }, now);
    process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-runs-db-'));
    await db.updateTable('runs').set({ pid: 999_999_999 }).execute();
    const dead = await lastRunOf(db, of, now);

    // Assert
    expect(going).toMatchObject({ state: 'running', startedAt: now.toISOString() });
    expect(overdue?.state).toBe('cut');
    expect(other).toBeNull();
    expect(dead?.state).toBe('cut');
  });

  it('tells a run whose process died without closing it', async () => {
    const day = '2026-10-16';
    const runId = '20261016T100000-implement-slice-879-dead';
    await db
      .insertInto('runs')
      .values({
        run_id: runId,
        day,
        repo: 'acme/product',
        task_type: 'implement-slice',
        label: 'issue #879',
        account: 'acme',
        worktree: '/w',
        host: (await import('node:os')).hostname(),
        pid: 999_999_999,
        started_at: '2026-10-16T10:00:00Z',
      })
      .execute();
    mkdirSync(join(process.env.RONIN_LOGS_DIR!, 'runs', day), { recursive: true });
    expect((await listRuns(1, new Date(2026, 9, 16, 12)))[0]).toMatchObject({ runId, state: 'cut' });
    writeFileSync(
      join(process.env.RONIN_LOGS_DIR!, 'runs', day, `${runId}.jsonl`),
      `${JSON.stringify({ type: 'run_start', runId, repo: 'acme/product', taskType: 'implement-slice', label: 'x', account: 'acme', worktree: '/w', pid: 999_999_999, startedAt: '2026-10-16T10:00:00Z' })}\n`,
    );
    expect((await listRuns(1, new Date(2026, 9, 16, 12)))[0].state).toBe('cut');
  });
});
