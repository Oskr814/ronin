import { Fragment } from 'react';
import { useQuery } from '@tanstack/react-query';
import { clock } from '@apps/dashboard/src/lib/runs.js';
import { useWords } from '../hooks.js';
import { Live } from '../Live.js';
import {
  canDo,
  inScope,
  itemById,
  type Item,
  openNewIssue,
  readTracker,
  repoColor,
  repoShort,
  S,
  safeRepo,
  select,
  TRACKER_KEY,
  trackerItemId,
  xplRows,
} from '../state.js';
import { Following } from './Following.js';
import { itemRef } from './itemText.js';
import { ItemRow } from './ItemRow.js';
import { isListed, listedProjects } from './listed.js';
import { projectItems } from '@apps/dashboard/src/lib/projects.js';
import { XplRow } from './XplRow.js';
import { issueMatches, ProjectRow } from './ProjectRow.js';
import { TrackerResults, useTrackerSearch } from './TrackerSearch.js';

export function Tree() {
  const words = useWords();
  const snap = S.snap!;
  // The open issues of a workspace's other tracker that ronin doesn't have
  // yet (#501, B6d; #699): in their workspace's first repo, after ronin's,
  // as more of its issues. Read every minute.
  const { data: tracker } = useQuery({ queryKey: TRACKER_KEY, queryFn: readTracker, refetchInterval: 60_000 });
  // Searching, the trackers' own search too (#501, step 3).
  const remote = useTrackerSearch(S.page === 'ajustes' || S.filter ? '' : S.q.trim());
  if (S.page === 'ajustes') return <div className="tree" id="tree" />;
  if (S.filter === 'queue') {
    const queue = snap.runner.queue;
    return (
      <div className="tree" id="tree">
        <div className="grp">
          <span>Esperando un lugar para un agente</span>
          <span className="n">{queue.length}</span>
        </div>
        {queue.length ? (
          queue.map((job, i) => (
            <div key={i} className="queue-row">
              <span className="dot pending" aria-hidden="true" />
              <span>
                {job.label}
                {job.repo ? (
                  <>
                    {' '}
                    <span style={{ color: 'var(--muted)' }}>{repoShort(job.repo)}</span>
                  </>
                ) : (
                  ''
                )}
              </span>
              <Live className="age" since={job.since} text={clock(Date.now() - Date.parse(job.since))} />
            </div>
          ))
        ) : (
          <div className="grp-empty">Nada en cola: todo lo que hay para hacer ya tiene lugar.</div>
        )}
      </div>
    );
  }
  const q = S.q.trim().toLowerCase();
  const num = /^#?(\d+)$/.exec(q)?.[1];
  // The PR number an issue was found by (one of its slices or its PRs).
  const prHit = (item: Item) =>
    num && item.number !== Number(num) && [...((item as { prs?: number[] }).prs ?? []), ...(item.slices ?? []).map((sl) => sl.prNumber)].includes(Number(num))
      ? Number(num)
      : null;
  const matchQ = (item: Item) =>
    `${item.title} ${itemRef(item, words(item.repo))} ${item.number ?? ''} ${item.linear?.id ?? ''}`.toLowerCase().includes(q) || prHit(item) !== null;
  // Without searching, the listed ones (ronin's issues, the ones it worked
  // on that are still open, the exploration PR) and the one open on the
  // page; searching, or filtering by a Linear cycle or project, every open
  // issue (#100). A closed one shows only while open or searched. A PR
  // without an issue or a release's entry in Novedades shows only while it runs.
  const shown = (item: Item) => {
    if (S.filter === 'running') return item.status === 'running' && (!q || matchQ(item));
    if (item.kind !== 'issue') return false;
    if (q) return matchQ(item) && inScope(item);
    return isListed(item);
  };
  const row = (item: Item) => <ItemRow key={item.id} item={item} hit={prHit(item)} />;
  // Neither filtering what runs, nor by a Linear cycle or project: they're in neither.
  const undelegated = (repo: string): Item[] =>
    S.filter || S.project || S.scope === 'cycle'
      ? []
      : (tracker?.queues ?? [])
          .filter((queue) => queue.repos[0] === repo)
          .flatMap((queue) => queue.issues.map((issue) => itemById(trackerItemId(queue, issue))))
          .filter((item): item is Item => Boolean(item) && !snap.items.some((had) => had.id === item!.id) && (!q || matchQ(item!)));
  // Offered only when nothing has that number, as an issue or one of its PRs.
  const found = num && snap.items.some((item) => item.number === Number(num) || prHit(item) !== null);
  // The apps ronin explores (#155), whose exploration PR is no longer pinned in its repo: searched by the app or the PR's number.
  const xpls = xplRows().filter(
    (r) => (S.filter !== 'running' || r.running) && (!q || r.app.toLowerCase().includes(q) || (num && r.pr?.number === Number(num))),
  );
  // The trackers' projects (#954), in their repo, with their issues under
  // them: an issue of one isn't a row of its own. A finished one is only in
  // Siguiendo (#1352). Not while filtering.
  const projects = S.filter ? [] : listedProjects();
  const inProject = new Set(projects.flatMap(projectItems));
  const projectShown = (p: (typeof projects)[number]) =>
    !q || `${p.title} ${p.key ?? ''}`.toLowerCase().includes(q) || p.issues.some((i) => issueMatches(i, q));
  // What the sidebar lists already: the trackers' search doesn't repeat it.
  const listedIds = new Set([
    ...snap.items.filter(shown).map((item) => item.id),
    ...(tracker?.queues ?? []).flatMap((queue) => queue.issues.map((issue) => trackerItemId(queue, issue))),
    ...projects.flatMap((p) => [p.id, ...projectItems(p)]),
  ]);
  // Corriendo ahora with nothing running (#1237): said as En cola says it, not as a search that found nothing.
  if (S.filter === 'running' && !q && !xpls.length && !snap.items.some(shown))
    return (
      <div className="tree" id="tree">
        <div className="grp">
          <span>Agentes trabajando</span>
          <span className="n">0</span>
        </div>
        <div className="grp-empty">Ningún agente trabajando ahora.</div>
      </div>
    );

  return (
    <div className="tree" id="tree">
      {S.filter !== 'running' && <Following q={q} />}
      {xpls.length ? (
        <>
          <div className="grp">
            <span>Exploraciones</span>
            <span className="n">{xpls.length}</span>
          </div>
          {xpls.map((r) => (
            <XplRow key={`${r.repo}|${r.app}`} r={r} />
          ))}
        </>
      ) : null}
      {snap.repos.map((repo, index) => {
        // A blocked one in its place, with its red dot: no group of its own.
        const items = [...snap.items.filter((item) => item.repo === repo && shown(item)), ...undelegated(repo)].filter((item) => !inProject.has(item.id));
        const groups = projects.filter((p) => p.repo === repo && !p.finished && projectShown(p));
        return (
          <Fragment key={repo}>
            <div className="grp">
              <span className="sq" style={{ background: repoColor(repo) }} />
              <b>{repoShort(repo)}</b>
              <span className="n">{items.length + groups.length}</span>
              {canDo(repo, 'acciones') ? (
                <button
                  className="grp-add"
                  data-new={repo}
                  title={`Nuevo issue en ${repoShort(repo)}`}
                  aria-label={`Nuevo issue en ${repoShort(repo)}`}
                  onClick={() => openNewIssue(repo)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              ) : null}
            </div>
            {groups.map((p) => (
              <ProjectRow key={p.id} project={p} />
            ))}
            {items.length ? (
              items.map(row)
            ) : groups.length ? null : (
              <div className="grp-empty">
                {q || S.filter
                  ? 'Nada coincide.'
                  : S.scope === 'cycle' || S.project
                    ? `Ningún issue abierto ${S.scope === 'cycle' ? 'en este ciclo' : ''}${S.project ? ' para este proyecto' : ''}.`
                    : 'Nada en curso ni corridas en los últimos 3 días.'}
              </div>
            )}
            {/* A number nothing listed has: open it anyway (a closed issue, a PR without an issue). */}
            {num && !found && safeRepo(repo) ? (
              <button className="item open-n" data-id={`${repo}#${num}`} onClick={() => void select(`${repo}#${num}`)}>
                <span className="dot pending" aria-hidden="true" />
                <span className="t">Abrir #{num}</span>
                <span className="sub">{repoShort(repo)}, aunque esté cerrado o no tenga issue</span>
              </button>
            ) : null}
            {q ? (
              <TrackerResults repo={repo} first={index === 0} groups={remote.groups} waiting={remote.waiting} retry={remote.retry} shown={listedIds} />
            ) : null}
          </Fragment>
        );
      })}
    </div>
  );
}
