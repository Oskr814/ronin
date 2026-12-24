import { existsSync } from 'node:fs';
import { sees } from '@domains/access/access.js';
import { visibleRuns } from '@domains/access/visible.js';
import { getMeeting, listMeetings } from '@domains/meetings/meetings.js';
import type { Meeting, ProposedIssue } from '@domains/meetings/types.js';
import { isWorkspaceItem } from '@platform/actions/catalog/chat.js';
import { HISTORY_DAYS, itemKey, readRunLines, runPath, type RunSummary } from '@platform/agents/runs.js';
import { stepText } from '@platform/agents/run-record.js';
import { maskCredentials } from '@platform/mask-credentials.js';
import { itemRunKeys } from '@apps/api/dashboard/items/list.js';
import { itemRef } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';

// What ronin keeps of its own work, read from the chat (#1146): an issue's
// runs with the end of one's transcript, and what it proposed out of a
// meeting. Only what who wrote the message sees in ronin. Nothing here writes.

type Read = { result: Record<string, unknown> } | { why: string };

const MAX_RUNS = 10;
// The end of a transcript says how it went.
const LOG_TAIL = 12_000;
const MAX_STEP = 1_500;
const MAX_MEETINGS = 20;

// tone: keep, an answer to the agent.
export const ITEM_NOT_SEEN = 'Ese issue o pull request no existe, o quien te escribió no lo ve en ronin.';
// tone: keep, an answer to the agent.
export const WHICH_ITEM = 'Esta conversación no es de un issue: di de cuál en item, como dueño/nombre#27.';
// tone: keep, an answer to the agent.
export const RUN_NOT_SEEN = 'Esa corrida no es de ese issue, o ya no está en la lista.';
// tone: keep, an answer to the agent.
export const MEETING_NOT_SEEN = 'Esa reunión no existe, o quien te escribió no la ve en ronin.';

const runView = (run: RunSummary) => ({
  run: run.runId,
  task: run.taskType,
  state: run.state,
  startedAt: run.startedAt,
  ...(run.durationMs !== undefined ? { minutes: Math.round(run.durationMs / 60_000) } : {}),
  ...(run.sliceIndex !== undefined ? { part: run.sliceTitle ?? run.sliceIndex } : {}),
  ...(run.error ? { error: maskCredentials(run.error) } : {}),
  ...(run.lastStep ? { lastStep: maskCredentials(run.lastStep) } : {}),
});

// Its steps, the last ones; null when its file is gone.
function logOf(run: RunSummary): string | null {
  const file = runPath(run.runId);
  if (!file || !existsSync(file)) return null;

  const steps = readRunLines(file).filter((line) => ['text', 'tool', 'tool_error'].includes(line.type));
  const text = maskCredentials(steps.map((line) => `${line.type === 'tool_error' ? '[error] ' : ''}${stepText(line).slice(0, MAX_STEP)}`).join('\n'));

  return text.length > LOG_TAIL ? `[…principio recortado]\n${text.slice(-LOG_TAIL)}` : text;
}

export async function readRuns(person: Person, id: string, wanted?: string): Promise<Read> {
  if (isWorkspaceItem(id)) return { why: WHICH_ITEM };
  const ctx = await itemRef(person.access, id);
  if (!ctx) return { why: ITEM_NOT_SEEN };

  // An issue's and its pull request's are the same work's.
  const { ref, entry } = ctx;
  const other = ref.kind === 'pr' ? ref.issue : ref.pr;
  const keys = new Set([id, ...(other !== undefined ? [`${entry.productRepo}#${other}`] : [])].flatMap((one) => [one, ...itemRunKeys(one, ctx.gh)]));
  const runs = (await visibleRuns(person.access, HISTORY_DAYS)).filter((run) => keys.has(itemKey(run))).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const chosen = wanted === undefined ? runs[0] : runs.find((run) => run.runId === wanted);
  if (wanted !== undefined && !chosen) return { why: RUN_NOT_SEEN };

  return {
    result: {
      item: id,
      days: HISTORY_DAYS,
      total: runs.length,
      runs: runs.slice(0, MAX_RUNS).map(runView),
      ...(chosen ? { log: { run: chosen.runId, text: logOf(chosen) } } : {}),
    },
  };
}

const headOf = (m: Meeting) => ({ meeting: `R-${m.number}`, repo: m.repo, title: m.title, at: m.at ?? m.createdAt, status: m.status });

// What was made of a proposal, if someone approved it.
function outcomeOf(m: Meeting, id: string): Record<string, unknown> {
  const made = m.results?.[id];
  if (!made) return {};

  return made.ok ? { created: made.url } : { failed: made.error };
}

const issueView = (m: Meeting, i: ProposedIssue) => ({
  title: i.title,
  body: i.body,
  why: i.why,
  ...(i.project ? { project: i.project } : {}),
  ...(i.cycle ? { cycle: i.cycle } : {}),
  ...(i.assignee ? { assignee: i.assignee } : {}),
  ...outcomeOf(m, i.id),
});

export async function readMeeting(person: Person, ref?: string): Promise<Read> {
  if (ref === undefined) {
    const seen = (await listMeetings()).filter((m) => sees(person.access, m.repo)).sort((a, b) => b.number - a.number);

    return { result: { total: seen.length, meetings: seen.slice(0, MAX_MEETINGS).map(headOf) } };
  }

  const m = await getMeeting(Number(ref.slice(2)));
  if (!m || !sees(person.access, m.repo)) return { why: MEETING_NOT_SEEN };

  const p = m.proposals;

  return {
    result: {
      ...headOf(m),
      ...(p
        ? {
            summary: p.summary,
            projects: p.projects.map((project) => ({
              name: project.name,
              description: project.description,
              why: project.why,
              ...outcomeOf(m, project.id),
              issues: project.issues.map((i) => issueView(m, i)),
            })),
            issues: p.issues.map((i) => issueView(m, i)),
            comments: p.comments.map((c) => ({ issue: c.issue, title: c.issueTitle, body: c.body, why: c.why, ...outcomeOf(m, c.id) })),
            discarded: p.discarded.map((d) => ({ topic: d.topic, why: d.why })),
          }
        : {}),
    },
  };
}
