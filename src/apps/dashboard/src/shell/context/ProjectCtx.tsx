import { useQuery } from '@tanstack/react-query';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { ofProject, progressText, projectOfItem, projectRef, shortKey, type Project } from '@apps/dashboard/src/lib/projects.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { useSnapshot, useWords } from '../hooks.js';
import { IssueMark, openIssue, openNumbers } from '../sidebar/ProjectRow.js';
import { itemById, openProject, type Item } from '../state.js';

// A tracker's project's issues (#954), with the format of a spec's slices:
// on its page's context column, and on one of its issues'. `current`: the
// issue whose page it is.
export function ProjectIssues({ project, current }: { project: Project; current?: string }) {
  const w = useWords()(project.repo);
  return (
    <section className="orch">
      <h3>
        {capital(w.issue.many)} {ofProject(project)}
      </h3>
      <div className="parent">
        <Dot cls={project.open ? 'live' : 'pending'} />
        <button className="slt" title={project.title} onClick={() => openProject(project.id)}>
          {projectRef(project)}
        </button>
        <small>{progressText(project)}</small>
      </div>
      <div className="kidsx">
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
            <div key={issue.item} className={`sl${issue.done || prs.length || item?.status === 'running' ? '' : ' pending'}`}>
              <IssueMark issue={issue} item={item} repo={project.repo} />
              <button className={`slt${current === issue.item ? ' cur' : ''}`} onClick={() => openIssue(project, issue)}>
                {shortKey(issue.key)} · {issue.title}
              </button>
              <span />
              <small>{text}</small>
            </div>
          );
        })}
      </div>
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
