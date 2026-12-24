import type { Access } from '@domains/access/types.js';
import { visibleRuns } from '@domains/access/visible.js';
import { itemKey } from '@platform/agents/runs.js';
import { readRunChanges, type RunFile } from '@platform/agents/run-changes-store.js';
import { getDb } from '@platform/db/db.js';
import { sliceOfIssue } from './detail.js';
import { itemRunKeys } from './list.js';
import { itemRef } from './service.js';

// What the item's run going on has changed so far (#1345), in Archivos:
// the last look its process gave its checkout (agents/run-changes.ts).

// A run going on started at most this long ago: far more than any lasts.
const DAYS = 2;

export interface RunFilesView {
  // Null: none is going on, or it doesn't write code.
  run: { runId: string; taskType: string } | null;
  version?: string;
  commits?: number;
  agoMs?: number;
  // Null: the ones of the version asked with (`seen`).
  files?: RunFile[] | null;
}

// Null for an item the person doesn't see.
export async function runFilesOf(access: Access, id: string, seen?: string): Promise<RunFilesView | null> {
  const ctx = await itemRef(access, id);
  if (!ctx) return null;

  // A part's page (#1002) shows its own part's, not another's.
  const part = sliceOfIssue(ctx.gh, id);
  const keys = part ? itemRunKeys(part.work.id, ctx.gh) : itemRunKeys(id, ctx.gh);
  if (ctx.ref.kind !== 'issue' && ctx.ref.pr !== undefined) keys.push(`${ctx.entry.productRepo}#${ctx.ref.pr}`);
  const going = (await visibleRuns(access, DAYS))
    .filter((run) => run.state === 'running' && keys.includes(itemKey(run)))
    .filter((run) => !part || run.sliceIndex === undefined || run.sliceIndex === part.slice.index)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const read = await readRunChanges(
    getDb(),
    going.map((run) => run.runId),
    seen,
  );
  if (!read) return { run: null };

  const { runId, ...changes } = read;

  return { run: { runId, taskType: going.find((run) => run.runId === runId)!.taskType }, ...changes };
}
