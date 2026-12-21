import type { PointerEvent } from 'react';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { capital } from './words.js';
import { hideTip, tip } from './tip.js';

// What groups issues in a tracker (#954): a JIRA epic, a Linear project, a
// GitHub milestone or parent issue, as ronin's one type, a project. The
// word for it is its tracker's (the server's vocabulary), never written here.

export type Project = Snapshot['projects'][number];
export type ProjectIssue = Project['issues'][number];

export const doneOf = (p: Pick<Project, 'issues'>) => p.issues.filter((i) => i.done).length;
// «2 de 5 completados».
export const progressText = (p: Pick<Project, 'issues'>) => `${doneOf(p)} de ${p.issues.length} ${p.issues.length === 1 ? 'completado' : 'completados'}`;
// Its key as people say it (SAN-20, #20), or its name when it has none (a Linear project, a milestone).
export const shortKey = (key: string) => key.replace(/^.*(#\d+)$/, '$1');
export const projectRef = (p: Pick<Project, 'key' | 'title'>) => (p.key ? shortKey(p.key) : p.title);
// «Épico de JIRA», «Milestone de GitHub».
export const projectKindText = (p: Pick<Project, 'term' | 'trackerName'>) => `${capital(p.term.one)} de ${p.trackerName}`;
// «del épico», «del milestone».
export const ofProject = (p: Pick<Project, 'term'>) => (p.term.article === 'el' ? `del ${p.term.one}` : `de la ${p.term.one}`);

// What the project has in the dashboard: its issues, and the issue of the
// spec whose parts they are (#1141), which isn't one of them.
export const projectItems = (p: Pick<Project, 'issues' | 'specs'>) => [...p.issues.map((i) => i.item), ...p.specs.map((s) => s.item)];

// The project an issue is in, of the ones the sidebar has.
export const projectOfItem = (snap: Snapshot | null | undefined, item: string): Project | undefined =>
  (snap?.projects ?? []).find((p) => projectItems(p).includes(item));

// The change of an issue to show: the last one still open, or the last one.
export const openChanges = (i: ProjectIssue) => i.changes.filter((c) => c.state === 'open' || c.state === 'draft');

// The same icon for every tracker: a box, what groups.
export function ProjectIcon({ label }: { label: string }) {
  return (
    <svg className="proj-ic" viewBox="0 0 16 16" role="img" aria-label={label}>
      <title>{label}</title>
      <path d="M8 1.2 14 4.6v6.8L8 14.8 2 11.4V4.6z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M2.3 4.8 8 8l5.7-3.2M8 8v6.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

// A title cut by the sidebar's width: the dashboard's tooltip shows it whole, only when it's cut.
export const fullTitle = (text: string) => {
  const shown = tip(text);
  return {
    ...shown,
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const el = e.currentTarget;
      if (el.scrollWidth > el.clientWidth) shown.onPointerMove(e);
      else hideTip();
    },
  };
};
