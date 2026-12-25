import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import type { PageIssueView, ProjectPageView, WaitView } from '@apps/api/dashboard/projects/page.js';
import { runTitle } from '@apps/dashboard/src/lib/runs.js';
import type { Project, ProjectIssue } from '@apps/dashboard/src/lib/projects.js';

// What a project's page shows of each of its issues (#954): its changes,
// the tracker's and ronin's, and what ronin does with it.

export type ProjectPage = ProjectPageView;
// Each one with who has it in the tracker, what goes on with it, and what it waits for.
export type PageIssue = PageIssueView;
export type Wait = WaitView;

// Who says it, when it isn't the reading of the issues and the code.
export const waitSource = (x: Wait, p: Pick<ProjectPage, 'trackerName'>, me: string) =>
  x.from === 'tracker' ? `según ${p.trackerName}` : x.from === 'person' ? (x.by === me ? 'lo indicaste tú' : `lo indicó ${x.by}`) : null;

export type Ordered = Pick<PageIssue, 'item' | 'key' | 'title' | 'now' | 'waits' | 'delegated'>;

// How it goes, in a few words.
export function shapeText(issues: Ordered[], slots: number): string {
  const wait = issues.filter((i) => i.waits?.length);
  const start = issues.length - wait.length;
  if (!wait.length) return `Ninguno depende de otro: se hacen hasta ${slots} a la vez`;
  const next = new Set(wait.map((i) => i.waits![0].item));
  if (start === 1 && wait.every((i) => i.waits!.length === 1) && next.size === wait.length) return 'Uno tras otro: cada uno espera al anterior';
  if (!start) return `${wait.length === 1 ? 'Espera' : 'Esperan'} a otro que ya está en curso`;

  return `${start} ${start === 1 ? 'puede' : 'pueden'} empezar, ${wait.length} ${wait.length === 1 ? 'espera' : 'esperan'} a otro`;
}

// Pending, without a change and not delegated yet: what can be marked.
export const delegable = (i: PageIssue) => !whyNot(i);

// Why it can't be marked, or null when it can.
export function whyNot(i: PageIssue, w?: Words): string | null {
  if (i.done) return 'Ya está completado';
  if (!i.open) return 'Está cerrado';
  if (i.delegated) return 'Ya está delegado';
  if (i.changes.some((c) => c.state === 'open' || c.state === 'draft')) return `Ya tiene ${w?.change.a ?? 'un cambio'} abierto`;

  return null;
}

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

// What goes on with its work now, under its title: its state in the
// tracker and who has it have their own columns. Null when nothing does.
export interface Activity {
  dot: 'live' | 'pending' | 'warn' | 'crit';
  text: string;
}
export function activityOf(issue: PageIssue, item?: SnapshotItem): Activity | null {
  if (issue.done || !issue.open) return null;
  if (item?.status === 'blocked') return { dot: 'crit', text: 'Bloqueado' };
  if (item?.status === 'running' || issue.now === 'running') return { dot: 'live', text: issue.run ? runTitle(issue.run) : 'En curso' };
  if (item?.paused) return { dot: 'warn', text: 'Pausado' };
  if (issue.now === 'review') return { dot: 'warn', text: 'Espera revisión' };
  if (issue.now === 'ordering') return { dot: 'pending', text: 'Por ordenar' };
  if (issue.now === 'queued') return { dot: 'pending', text: 'En cola' };

  return null;
}

// The chip of its state in the tracker.
export const stateTone = (issue: PageIssue, item?: SnapshotItem) =>
  issue.done
    ? 'ok'
    : !issue.open
      ? 'idle'
      : item?.status === 'running' || issue.changes.some((c) => c.state === 'open' || c.state === 'draft')
        ? 'run'
        : issue.started
          ? 'run'
          : 'plain';

// What counts as done, as its tracker says it.
export function doneRule(p: Pick<Project, 'tracker' | 'trackerName' | 'kind'>, w: Words): string {
  if (p.tracker === 'linear')
    return `Completado es ${w.issue.a} en un estado de tipo «completado» de su equipo en Linear. Los cancelados no cuentan. Se lee de Linear en cada tick.`;
  if (p.tracker === 'github')
    return `Completado es ${p.kind === 'parent' ? 'un sub-issue cerrado' : `${w.issue.a} cerrado`} como completado. Los cerrados como «no planeado» no cuentan. Se lee de GitHub en cada tick.`;

  return `Completado es lo que ${p.trackerName} da por terminado, lo haya hecho el agente o no. Se lee de ${p.trackerName} en cada tick.`;
}

// What a click on a checkbox leaves marked. With Shift, from the last one
// clicked to this one, all as this one is left: the ones that can't be marked stay
// out, and so do the ones someone else has, which are marked one by one.
export function markedAfter(issues: PageIssue[], on: ReadonlySet<string>, item: string, yes: boolean, from: string | null): Set<string> {
  const start = from === null || !on.size ? -1 : issues.findIndex((i) => i.item === from);
  const end = issues.findIndex((i) => i.item === item);
  const range = start < 0 ? [] : issues.slice(Math.min(start, end), Math.max(start, end) + 1).filter((i) => delegable(i) && (!yes || !i.assignee));
  const next = new Set(on);
  for (const key of [...range.map((i) => i.item), item]) {
    if (yes) next.add(key);
    else next.delete(key);
  }

  return next;
}

export const counted = (n: number, word: { one: string; many: string }) => `${n} ${n === 1 ? word.one : word.many}`;

// When they start: one alone, at once; several, in the order they need.
export const startsText = (n: number, slots: number) =>
  n === 1 ? 'Empieza cuando haya un lugar libre' : `Se hacen en el orden que corresponda, hasta ${slots} a la vez`;
