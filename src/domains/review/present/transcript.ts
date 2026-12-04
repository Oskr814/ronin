import { existsSync } from 'node:fs';
import { readRunLines, runPath, type RunSummary } from '@platform/agents/runs.js';
import { stepText } from '@platform/agents/run-record.js';

// Where the explanation of a ronin PR comes from (#479): the runs that wrote
// its code, as their records have them (what the agent said and did, each
// step already cut to a line of the log). The decisions and what was
// discarded are the real ones, not a justification made up afterwards.

// The runs that write or change a PR's code.
const CODE_TASKS = new Set(['implement-slice', 'fix-issue', 'fix-review', 'fix-e2e', 'fix-comments', 'fix-internal-review', 'fix-findings', 'review-request']);

// Enough to tell the story of a big PR, small enough to read in one go.
export const MAX_TRANSCRIPT = 200_000;

// Of an item's runs (newest first, as listRuns gives them), the ones that
// wrote code and ended, oldest first: the order the code was written in.
export function codeRuns(runs: RunSummary[]): string[] {
  return runs
    .filter((r) => CODE_TASKS.has(r.taskType) && r.endedAt)
    .reverse()
    .map((r) => r.runId);
}

// Each run with a header, then its steps. Too long, the tools go first
// (what it ran and read), keeping what it said; then the oldest runs.
export function transcriptOf(runIds: string[], read = readRun): string {
  const runs = runIds.map(read).filter((r): r is NonNullable<typeof r> => r !== null);
  const render = (withTools: boolean) =>
    runs.map((r) => [r.header, ...r.steps.filter((s) => withTools || s.type !== 'tool').map((s) => s.text)].join('\n')).join('\n\n');
  const full = render(true);
  if (full.length <= MAX_TRANSCRIPT) return full;
  const said = render(false);
  return said.length <= MAX_TRANSCRIPT ? said : `[…corridas anteriores recortadas]\n${said.slice(-MAX_TRANSCRIPT)}`;
}

function readRun(runId: string): { header: string; steps: Array<{ type: string; text: string }> } | null {
  const path = runPath(runId);
  if (!path || !existsSync(path)) return null;
  const lines = readRunLines(path);
  const start = lines[0];
  if (start?.type !== 'run_start') return null;
  const steps = lines
    .filter((l) => l.type === 'text' || l.type === 'tool' || l.type === 'tool_error')
    .map((l) => ({ type: l.type, text: l.type === 'text' ? stepText(l) : `[${l.type === 'tool' ? 'herramienta' : 'error'}] ${stepText(l)}` }));
  return { header: `=== ${String(start.taskType)}: ${String(start.label ?? '')} (${String(start.startedAt)})`, steps };
}
