import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import type { Project, ProjectIssue } from '@apps/dashboard/src/lib/projects.js';

// What a project's page shows of each of its issues (#954): its changes,
// the tracker's and ronin's, and what ronin does with it.

export type ProjectPage = Project & { body: string };

export interface ChangeShown {
  number: number;
  url: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  author: string | null;
}

// Its changes by number: the tracker's, and ronin's open one if the tracker doesn't show it yet.
export function changesShown(issue: ProjectIssue, item?: SnapshotItem): ChangeShown[] {
  const shown: ChangeShown[] = issue.changes.flatMap((c) => (c.number === null ? [] : [{ number: c.number, url: c.url, state: c.state, author: c.author }]));
  const pr = item?.pr;
  if (pr && !shown.some((c) => c.number === pr.number))
    shown.push({ number: pr.number, url: pr.url, state: pr.isDraft ? 'draft' : 'open', author: pr.author ?? null });

  return shown;
}

// What ronin does with it, in a few words.
export function roninText(issue: ProjectIssue, item?: SnapshotItem): string {
  if (item?.status === 'running') return 'ronin lo implementa';
  if (item?.status === 'blocked') return 'bloqueado';
  if (issue.inRonin) return issue.done ? 'ronin lo hizo' : 'delegado';

  return 'sin delegar';
}

// The chip of its state in the tracker.
export const stateTone = (issue: ProjectIssue, item?: SnapshotItem) =>
  issue.done
    ? 'ok'
    : !issue.open
      ? 'idle'
      : item?.status === 'running' || issue.changes.some((c) => c.state === 'open' || c.state === 'draft')
        ? 'run'
        : 'plain';

// What counts as done, as its tracker says it.
export function doneRule(p: Pick<Project, 'tracker' | 'trackerName' | 'kind'>, w: Words): string {
  if (p.tracker === 'linear')
    return `Completado es ${w.issue.a} en un estado de tipo «completado» de su equipo en Linear. Los cancelados no cuentan. Se lee de Linear en cada tick.`;
  if (p.tracker === 'github')
    return `Completado es ${p.kind === 'parent' ? 'un sub-issue cerrado' : `${w.issue.a} cerrado`} como completado. Los cerrados como «no planeado» no cuentan. Se lee de GitHub en cada tick.`;

  return `Completado es lo que ${p.trackerName} da por terminado, lo haya hecho ronin o no. Se lee de ${p.trackerName} en cada tick.`;
}
