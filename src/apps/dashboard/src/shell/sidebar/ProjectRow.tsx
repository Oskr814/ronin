import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { RunDot } from '@apps/dashboard/src/lib/runs.js';
import { fullTitle, openChanges, progressText, ProjectIcon, projectRef, shortKey, type Project, type ProjectIssue } from '@apps/dashboard/src/lib/projects.js';
import { unfollowIt } from '@apps/dashboard/src/lib/follows.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { ProgressRing } from '@ui/components/progress-ring/ProgressRing.js';
import { useWords } from '../hooks.js';
import { itemById, knowItem, openProject, S, select, toggleFolded, type Item } from '../state.js';

// A tracker's project in the sidebar (#954), as an issue with its slices:
// its row (the icon, its title and how many of its issues are done) and
// its issues, each with its state and its open pull requests. Folded, only
// its row and, searching, the issues that match. An issue delegated to
// ronin is here, not on a row of its own.

// What an issue shows: ronin working on it, its last change, or the issue as it stands.
export function IssueMark({ issue, item, repo }: { issue: ProjectIssue; item?: Item; repo: string }) {
  if (item?.status === 'running') return <RunDot state="running" />;
  const last = issue.changes[issue.changes.length - 1];
  if (!issue.done && item?.pr) return <GhIcon kind="pr" state={item.pr.isDraft ? 'draft' : 'open'} repo={repo} />;
  if (!issue.done && last) return <GhIcon kind="pr" state={last.state} repo={repo} />;

  return <GhIcon kind="issue" state={issue.done ? 'completed' : issue.open ? 'open' : 'not_planned'} repo={repo} />;
}

// Its open changes, the tracker's and ronin's, by number.
export function openNumbers(issue: ProjectIssue, item?: Item): number[] {
  const numbers = openChanges(issue).flatMap((c) => (c.number === null ? [] : [c.number]));
  if (item?.pr && !numbers.includes(item.pr.number)) numbers.push(item.pr.number);

  return numbers;
}

// Opens one of its issues, or its spec's: known by its id, in the project's repo, with its title until its page reads it.
export function openIssue(project: Pick<Project, 'repo'>, issue: Pick<ProjectIssue, 'item' | 'title'>) {
  knowItem(issue.item, 'issue', project.repo);
  const extra = S.extra[issue.item];
  if (extra && extra.title !== issue.title && !S.snap?.items.some((i) => i.id === issue.item)) S.extra[issue.item] = { ...extra, title: issue.title } as Item;
  void select(issue.item);
}

// Whether the sidebar's search finds it, by its title or its key.
export const issueMatches = (issue: Pick<ProjectIssue, 'title' | 'key'>, q: string) => `${issue.title} ${issue.key}`.toLowerCase().includes(q);

export function ProjectRow({ project, followed = false }: { project: Project; followed?: boolean }) {
  const w = useWords()(project.repo);
  const label = capital(project.term.one);
  const done = project.issues.filter((i) => i.done).length;
  const folded = S.folded.includes(project.id);
  const q = S.q.trim().toLowerCase();
  const issues = folded ? project.issues.filter((i) => q && issueMatches(i, q)) : project.issues;
  const foldLabel = `${folded ? 'Mostrar' : 'Ocultar'} los issues de ${projectRef(project)}`;
  const row = (
    <button className="item proj" data-id={project.id} aria-current={S.page === 'proyecto' && S.proj === project.id} onClick={() => openProject(project.id)}>
      <ProjectIcon label={label} />
      <span className="t" {...fullTitle(project.key ? `${project.title} · ${shortKey(project.key)}` : project.title)}>
        {project.title}
      </span>
      <span className="age ring-c" title={progressText(project)}>
        <ProgressRing done={done} total={project.issues.length} />
        {done} / {project.issues.length}
      </span>
    </button>
  );
  // In its box with its issues (#1002), as an issue with its slices.
  return (
    <div className={`pgroup${issues.length ? '' : ' folded'}`}>
      <div className={`proj-head${followed ? ' follow-row' : ''}`}>
        <button className="proj-fold" aria-expanded={!folded} title={foldLabel} aria-label={foldLabel} onClick={() => toggleFolded(project.id)}>
          <svg className="chev" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m9 6 6 6-6 6" />
          </svg>
        </button>
        {row}
        {followed ? (
          <button
            className="unfollow"
            title="Dejar de seguir"
            aria-label={`Dejar de seguir ${projectRef(project)}`}
            onClick={() => void unfollowIt(project.id)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        ) : null}
      </div>
      {issues.length ? (
        <div className="kids proj-kids">
          {issues.map((issue) => {
            const item = itemById(issue.item);
            const prs = openNumbers(issue, item);
            const ref = shortKey(issue.key);
            return (
              <button key={issue.item} className="kid" data-id={issue.item} aria-current={S.sel === issue.item} onClick={() => openIssue(project, issue)}>
                <IssueMark issue={issue} item={item} repo={project.repo} />
                <span className="t" {...fullTitle(`${ref} · ${issue.title}`)}>
                  {ref} · {issue.title}
                </span>
                <span className="age">{prs.length ? prs.map((n) => w.change.ref(n)).join(' ') : issue.done ? '' : '—'}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
