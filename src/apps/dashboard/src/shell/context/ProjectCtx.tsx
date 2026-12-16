import { useQuery } from '@tanstack/react-query';
import { ProgressRing } from '@ui/components/progress-ring/ProgressRing.js';
import { ofProject, progressText, ProjectIcon, projectOfItem, projectRef, shortKey, type Project } from '@apps/dashboard/src/lib/projects.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { useSnapshot, useWords } from '../hooks.js';
import { IssueMark, openIssue, openNumbers } from '../sidebar/ProjectRow.js';
import { itemById, openProject, type Item } from '../state.js';

// A tracker's project's issues (#954), with the format of an issue's slices (SlicesCtx):
// on its page's context column, and on one of its issues'. `current`: the
// issue whose page it is.
export function ProjectIssues({ project, current }: { project: Project; current?: string }) {
  const w = useWords()(project.repo);
  const done = project.issues.filter((i) => i.done).length;
  return (
    <section className="orch">
      <h3>
        {capital(w.issue.many)} {ofProject(project)}
      </h3>
      <div className="sl-head">
        <ProjectIcon label={capital(project.term.one)} />
        <button className="slt" title={project.title} onClick={() => openProject(project.id)}>
          {project.key ? `${projectRef(project)} · ${project.title}` : project.title}
        </button>
        <span className="ring-c" title={progressText(project)}>
          <ProgressRing done={done} total={project.issues.length} />
          {done} / {project.issues.length}
        </span>
      </div>
      <ol className="sl-list">
        {project.issues.map((issue) => {
          const item = itemById(issue.item);
          const prs = openNumbers(issue, item);
          const text = issue.done
            ? 'completado'
            : item?.status === 'running'
              ? 'ronin lo implementa'
              : prs.length
                ? prs.map((n) => w.change.ref(n)).join(', ')
                : issue.state.toLowerCase();
          return (
            <li key={issue.item} className={current === issue.item ? 'here' : undefined}>
              <IssueMark issue={issue} item={item} repo={project.repo} />
              <div className="b">
                <button className="slt" onClick={() => openIssue(project, issue)}>
                  {issue.title}
                </button>
                <small>
                  {shortKey(issue.key)} · {text}
                </small>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

// A project's page's context column: the sidebar's when it lists it, else what its page read.
export function ProjectCtx({ id }: { id: string }) {
  const snap = useSnapshot();
  const read = useQuery<Project>({ queryKey: ['project', id], enabled: false }).data;
  const project = (snap.projects ?? []).find((p) => p.id === id) ?? read;
  return project ? <ProjectIssues project={project} /> : null;
}

// On one of its issues' page: the project it's in.
export function ItemProject({ item }: { item: Item }) {
  const project = projectOfItem(useSnapshot(), item.id);
  return project ? <ProjectIssues project={project} current={item.id} /> : null;
}
