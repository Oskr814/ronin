import { WorkspaceMenu } from './WorkspaceMenu.js';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { client, ok } from '../api.js';
import { GhIcon, LinearIcon } from '../lib/github.js';
import { announce, useFlash } from '../lib/motion.js';
import { clock, Dot, RunDot, runKind } from '../lib/runs.js';
import { short } from '@ui/time.js';
import { Live } from './Live.js';
import {
  AJ_SECTIONS,
  canDo,
  changed,
  chooseFilter,
  goHome,
  inScope,
  itemById,
  type Item,
  linearRepos,
  openSettings,
  openDeploys,
  openExploration,
  openExplorations,
  openMetrics,
  openNewIssue,
  openRequest,
  openRequests,
  openMeetings,
  openSlice,
  projectColor,
  queryClient,
  refresh,
  repoColor,
  repoShort,
  S,
  safeRepo,
  saveScope,
  select,
  readTracker,
  toast,
  TRACKER_KEY,
  trackerItemId,
  xplCounts,
  xplRows,
  xplToDecide,
} from './state.js';
import { type ExplorationRow, useCommonWords, useWords } from './hooks.js';
import { capital, type Words } from '../lib/words.js';
import { unfollowIt, useFollows, type Follow } from '../lib/follows.js';

// The sidebar: where to go (Hoy, what runs, the queue, the pages), Linear's
// filter, and the work, repo by repo. Ajustes has its own.

export const cycleName = (c: { name?: string; number: number }) => c.name || `Ciclo ${c.number}`;

type Slice = NonNullable<Item['slices']>[number];
// A slice: its PR's icon, or the pending dot while it has none.
export const SliceMark = ({ slice, repo }: { slice: Slice; repo?: string }) =>
  slice.status === 'pending' ? (
    <Dot cls="pending" />
  ) : (
    <GhIcon kind="pr" state={slice.status === 'open' ? (slice.draft ? 'draft' : 'open') : slice.status} repo={repo} />
  );

// In its repo's words (#611): «#12», «pull request #12».
export function itemRef(item: Item, w: Words) {
  // A work of another tracker has no issue number: its key (ENG-12, #501).
  // One with a number is the repo's own on GitHub: «#12», even where the
  // workspace's tracker names its issues by key (Linear, JIRA).
  if (item.kind === 'issue') return item.number !== undefined ? `#${item.number}` : (item.key ?? '');
  if (item.kind === 'pr') return `${w.change.one} ${w.change.ref(item.number ?? '')}`;
  return item.lastRun ? runKind(item.lastRun) : '';
}

function itemAge(item: Item) {
  const run = item.lastRun;
  if (item.status === 'running' && run) return clock(Date.now() - Date.parse(run.startedAt));
  if (item.status === 'blocked' && item.block) return short(Date.now() - Date.parse(item.block.at));
  return run ? short(Date.now() - Date.parse(run.endedAt ?? run.startedAt)) : '';
}
function itemLast(item: Item) {
  // A spec being talked over (#772): where it stands, not the last run's step.
  if (item.spec && item.note) return item.note;
  if (item.status === 'running') return item.lastRun?.lastStep ?? '';
  if (item.status === 'blocked') return item.block?.reason ?? 'bloqueado';
  if (item.note) return item.note;
  return item.lastRun?.lastStep ?? '';
}

// An issue with an open PR shows it with GitHub's PR icon (open or draft)
// right after its own number.
function itemSub(item: Item, w: Words): ReactNode[] {
  const parts: ReactNode[] = [itemRef(item, w)];
  if (item.kind === 'issue' && item.pr)
    parts.push(
      <span className="ipr">
        <GhIcon kind="pr" state={item.pr.isDraft ? 'draft' : 'open'} repo={item.repo} />
        {w.change.ref(item.pr.number)}
        {item.pr.author && item.pr.author !== 'ronin-agent' ? ` de ${item.pr.author}` : ''}
      </span>,
    );
  if (item.slices?.length)
    parts.push(`${item.slices.filter((s) => s.status === 'merged').length} de ${item.slices.length} ${item.slices.length === 1 ? 'slice' : 'slices'}`);
  else if (item.kind === 'pr' && item.pr?.author && item.pr.author !== 'ronin-agent') parts.push(`de ${item.pr.author}`);
  else if (item.kind !== 'other' && !item.pr && item.lastRun) parts.push(runKind(item.lastRun));
  return parts.filter(Boolean).flatMap((part, i) => (i ? [', ', <Fragment key={i}>{part}</Fragment>] : [<Fragment key={i}>{part}</Fragment>]));
}

const EXPLORE_ICON = (
  <svg className="pin-ico" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="8" />
    <path d="m15 9-2 4-4 2 2-4z" />
  </svg>
);

// An item's preview, on its sidebar row: ready to open, or still on its way
// (its data being prepared, or moving to a new commit).
function PreviewTag({ preview, w }: { preview: Item['preview']; w: Words }) {
  if (!preview) return null;
  // A live edit session on it (#752): whose, and how much it has unsaved.
  if (preview.live) {
    const n = preview.live.files;
    return (
      <span className="pvtag live" title={`Sesión en vivo de ${preview.live.owner}${n ? ` · ${n} ${n === 1 ? 'archivo' : 'archivos'} sin guardar` : ''}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 20l4-1 11-11-3-3L5 16z" />
          <path d="M14 6l3 3" />
        </svg>
        {n ? `en vivo · ${n}` : 'en vivo'}
      </span>
    );
  }
  const ready = !preview.preparing && !preview.updating;
  const of = w.change.ref(preview.prNumber);
  const title = ready ? `Preview de ${of} lista` : preview.preparing ? `Preview de ${of}: preparando los datos` : `Preview de ${of}: actualizándose`;
  return (
    <span className={`pvtag ${ready ? 'ok' : 'prep'}`} title={title}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="4" width="18" height="13" rx="2" />
        <path d="M8 21h8M12 17v4" />
      </svg>
      {ready ? 'preview' : 'preview…'}
    </span>
  );
}

// The portal request an issue came from (#132), while it's still going:
// the request itself is on Pedidos del portal.
const pedidoOf = (item: Item) => (item.kind === 'issue' ? (S.snap?.pedidos ?? []).find((p) => p.repo === item.repo && p.issue === item.number) : undefined);

// The statuses a row is highlighted for when it moves into one (#372), and
// the last one each item was seen in.
const NOTICED = ['running', 'blocked', 'waiting'];
const seenStatus = new Map<string, string>();

// `hit`: the PR number the search found the issue by, whose slice shows highlighted.
function ItemRow({ item, hit }: { item: Item; hit: number | null }) {
  const w = useWords()(item.repo);
  const flash = useFlash(item.id, item.status, seenStatus, (status) => NOTICED.includes(status));
  useEffect(() => {
    if (flash && item.status === 'blocked') announce(`${item.title}: quedó bloqueado.`);
  }, [flash, item.status, item.title]);
  const pedido = pedidoOf(item);
  const last = itemLast(item);
  // A slice's PR open on its own page keeps its issue's slices in sight.
  const slicePr = (slice: Slice) => (slice.prNumber !== null ? `${item.repo}#${slice.prNumber}` : null);
  const showSlices =
    item.slices?.length &&
    (S.sel === item.id || item.slices.some((slice) => slicePr(slice) === S.sel) || item.status === 'running' || item.status === 'blocked' || hit);
  return (
    <>
      <button
        className={`item ${item.pinned ? 'pinned' : ''}${flash ? ' flash' : ''}`}
        data-id={item.id}
        aria-current={S.sel === item.id}
        title={item.pinned ? `${capital(w.change.one)} de exploración: sus fichas se revisan aquí` : undefined}
        onClick={() => void select(item.id)}
      >
        {/* The open one's page says it's going on: its row doesn't spin too (#519). */}
        {item.pinned ? EXPLORE_ICON : <RunDot state={item.status} still={S.sel === item.id} />}
        <span className="t">{item.title}</span>
        <Live className="age" since={item.status === 'running' && item.lastRun ? item.lastRun.startedAt : undefined} text={itemAge(item)} />
        <span className="sub">
          <PreviewTag preview={item.preview} w={w} />
          {item.spec && (
            <span
              className={`pvtag ${item.spec.working ? 'prep' : 'live'}`}
              title={item.spec.working ? 'Spec: ronin responde' : 'Spec: borrador, espera al equipo'}
            >
              spec
            </span>
          )}
          {pedido ? (
            <span className="pd-pn" title={`Del pedido P-${pedido.number} del portal`}>
              P-{pedido.number}
            </span>
          ) : null}
          <GhIcon kind={item.kind} state={item.github} repo={item.repo} />
          {itemSub(item, w)}
          {item.linear && (
            <>
              , <span className="red">{item.linear.id}</span>
            </>
          )}
          {item.linear?.project && !S.project && (
            <>
              ,{' '}
              <span className="ptag">
                <i style={{ background: projectColor(item.linear.project.id) }} />
                {item.linear.project.name}
              </span>
            </>
          )}
        </span>
        {last ? <span className="last">{last}</span> : null}
      </button>
      {showSlices ? (
        <div className="kids">
          {item.slices!.map((slice) => (
            <button
              key={slice.index}
              className={`kid ${hit && slice.prNumber === hit ? 'hit' : ''}`}
              data-id={item.id}
              aria-current={slicePr(slice) === S.sel}
              title={slice.prNumber !== null ? `Abrir ${w.change.the} ${w.change.ref(slice.prNumber)}` : undefined}
              onClick={() => void openSlice(item, slice.prNumber)}
            >
              <SliceMark slice={slice} repo={item.repo} />
              <span className="t">
                {slice.index + 1}. {slice.title}
              </span>
              <span className="age">{slice.prNumber ? w.change.ref(slice.prNumber) : ''}</span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

// One of what the person follows (Siguiendo): the item as the sidebar has
// it now when it's there, else as it was when followed.
function FollowRow({ f }: { f: Follow }) {
  const w = useWords()(f.repo);
  const known = f.kind === 'request' ? undefined : itemById(f.item);
  const listed = Boolean(known && S.snap?.items.some((i) => i.id === f.item));
  const n = f.kind === 'request' ? Number(f.item.slice(2)) : null;
  const current = n !== null ? S.page === 'pedido' && S.ped.n === n : S.sel === f.item;
  const ref = n !== null ? f.item : known ? itemRef(known, w) : f.item.split('#')[1] ? `#${f.item.split('#')[1]}` : f.item.split('/').pop();
  return (
    <div className="follow-row">
      <button
        className="item"
        data-id={f.item}
        aria-current={current}
        onClick={() => (n !== null ? openRequest(n) : void select(f.item, f.kind === 'pr' ? 'pr' : 'issue'))}
      >
        {known ? <RunDot state={known.status} still={current} /> : <span className="dot pending" aria-hidden="true" />}
        {/* Its title now when the sidebar lists it; one only known by its id has none yet. */}
        <span className="t">{(listed && known?.title) || f.title || ref}</span>
        <span className="sub">
          {n !== null ? <span className="pd-pn">{ref}</span> : ref} · {repoShort(f.repo)}
        </span>
      </button>
      <button className="unfollow" title="Dejar de seguir" aria-label={`Dejar de seguir ${f.title || ref}`} onClick={() => void unfollowIt(f.item)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>
  );
}

// What the person follows, atop the tree; searching, the ones that match.
function Following({ q }: { q: string }) {
  const follows = useFollows();
  const shown = q ? follows.filter((f) => `${f.title} ${f.item}`.toLowerCase().includes(q)) : follows;
  if (!shown.length) return null;
  return (
    <>
      <div className="grp">
        <span>Siguiendo</span>
        <span className="n">{shown.length}</span>
      </div>
      {shown.map((f) => (
        <FollowRow key={f.item} f={f} />
      ))}
    </>
  );
}

// An app a repo explores (#155): exploring it now, findings to decide on, or nothing pending.
function XplRow({ r }: { r: ExplorationRow }) {
  const w = useWords()(r.repo);
  const c = xplCounts(r);
  const current = S.page === 'exploracion' && S.xpl.repo === r.repo && S.xpl.app === r.app;
  // Open, its page says it's exploring: the row doesn't spin too (#519).
  const tone = r.running ? (current ? 'run' : 'live') : c?.decidir ? 'warn' : c?.esperando ? 'run' : 'idle';
  const sub = r.running
    ? `explorando${r.running.fn ? ` ${r.running.fn}` : ''}`
    : !r.pr
      ? `sin ${w.change.one} de exploración`
      : c
        ? c.decidir
          ? `${c.decidir} ${c.decidir === 1 ? 'ficha' : 'fichas'} por decidir`
          : c.esperando
            ? 'esperando a ronin'
            : 'nada por decidir'
        : `${w.change.one} ${w.change.ref(r.pr.number)}`;
  return (
    <button className="item" data-xpl={`${r.repo}|${r.app}`} aria-current={current} onClick={() => openExploration(r.repo, r.app)}>
      <Dot cls={tone} />
      <span className="t">{r.app}</span>
      <span className="age">{r.pr ? w.change.ref(r.pr.number) : ''}</span>
      <span className="sub">
        {repoShort(r.repo)}, {sub}
      </span>
    </button>
  );
}

// The sidebar's "en curso", from what Despliegues last read.
const depGoing = () =>
  (queryClient.getQueryData<Array<{ releases?: Array<{ deploy?: { state: string } }> }>>(['deploys']) ?? []).some((r) =>
    (r.releases ?? []).some((x) => x.deploy?.state === 'running'),
  );

function Quick() {
  const snap = S.snap!;
  if (S.page === 'ajustes') return <AjNav />;
  const running = snap.items.filter((item) => item.status === 'running').length;
  const queued = snap.runner.queue.length;
  const filter = (f: 'running' | 'queue') => () => chooseFilter(f);
  return (
    <div className="quick" id="quick">
      <button data-home aria-pressed={!S.sel && !S.page && !S.filter} onClick={goHome}>
        <svg viewBox="0 0 24 24">
          <path d="M3 12h4l3-8 4 16 3-8h4" />
        </svg>
        Hoy
      </button>
      <button data-filter="running" aria-pressed={S.filter === 'running'} onClick={filter('running')}>
        <svg viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="8" />
          <path d="M12 8v4l3 2" />
        </svg>
        Corriendo ahora<span className="c">{running}</span>
      </button>
      <button data-filter="queue" aria-pressed={S.filter === 'queue'} onClick={filter('queue')}>
        <svg viewBox="0 0 24 24">
          <path d="M4 6h16M4 12h16M4 18h10" />
        </svg>
        En cola<span className="c">{queued}</span>
      </button>
      {snap.portalAdmin || snap.pedidosTotal ? (
        <button data-portal aria-pressed={['pedidos', 'pedido'].includes(S.page ?? '') && !S.sel && !S.filter} onClick={() => openRequests()}>
          <svg viewBox="0 0 24 24">
            <path d="M5 4h14v16H5zM9 9h6M9 13h6M9 17h3" />
          </svg>
          Pedidos del portal<span className="c">{snap.pedidos?.length || ''}</span>
        </button>
      ) : null}
      {snap.repos.length ? (
        <button data-reuniones aria-pressed={['reuniones', 'reunion'].includes(S.page ?? '') && !S.sel && !S.filter} onClick={() => openMeetings()}>
          <svg viewBox="0 0 24 24">
            <path d="M4 6h16M4 12h10M4 18h7" />
            <circle cx="18" cy="16" r="3" />
          </svg>
          Reuniones<span className="c">{snap.reunionesPorRevisar || ''}</span>
        </button>
      ) : null}
      {snap.despliegues ? (
        <button data-dep-page aria-pressed={S.page === 'despliegues' && !S.sel && !S.filter} onClick={() => openDeploys()}>
          <svg viewBox="0 0 24 24">
            <path d="M12 3v12M7 10l5 5 5-5M5 20h14" />
          </svg>
          Despliegues<span className="c">{depGoing() ? 'en curso' : ''}</span>
        </button>
      ) : null}
      {xplRows().length ? (
        <button data-xpl-page aria-pressed={['exploraciones', 'exploracion'].includes(S.page ?? '') && !S.filter} onClick={() => openExplorations()}>
          <svg viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="6" />
            <path d="m20 20-4.5-4.5M14 8l-2 4-4 2 2-4z" />
          </svg>
          Exploraciones<span className="c">{xplToDecide() || ''}</span>
        </button>
      ) : null}
      {snap.access?.admin ? (
        <button data-mt-page aria-pressed={S.page === 'metricas' && !S.sel && !S.filter} onClick={() => openMetrics()}>
          <svg viewBox="0 0 24 24">
            <path d="M4 20V10M10 20V4M16 20v-7M21 20H3" />
          </svg>
          Métricas
        </button>
      ) : null}
    </div>
  );
}

// Ajustes' own: Tu cuenta, and Administración for admins.
function AjNav() {
  const snap = S.snap!;
  const button = (sec: string) => (
    <button
      data-aj={sec}
      aria-pressed={S.aj.sec === sec && !(sec === 'repos' && S.aj.repo) && !(sec === 'workspaces' && S.aj.workspace)}
      onClick={() => openSettings(sec, null)}
    >
      <svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: AJ_SECTIONS[sec].icon }} />
      {AJ_SECTIONS[sec].name}
    </button>
  );
  return (
    <div className="quick" id="quick">
      <button data-aj-back onClick={goHome}>
        <svg viewBox="0 0 24 24">
          <path d="m15 18-6-6 6-6" />
        </svg>
        Volver al tablero
      </button>
      <div className="aj-grp">
        Tu cuenta <span>{snap.me}</span>
      </div>
      {button('perfil')}
      {button('notificaciones')}
      {snap.access.admin ? (
        <>
          <div className="aj-grp">Administración</div>
          {button('general')}
          {button('workspaces')}
          {(snap.integrations?.list ?? []).map((w) => (
            <button
              key={w.slug}
              className="aj-sub"
              data-aj="workspaces"
              data-ajws={w.slug}
              aria-pressed={S.aj.sec === 'workspaces' && S.aj.workspace === w.slug}
              onClick={() => openSettings('workspaces', w.slug)}
            >
              <i className="aj-ws-dot" />
              {w.name}
            </button>
          ))}
          {button('usuarios')}
          {/* Without workspaces (no database), the repos' settings are a section of their own (#611). */}
          {snap.integrations ? null : button('repos')}
          {(snap.integrations ? [] : snap.repos).map((repo) => (
            <button
              key={repo}
              className="aj-sub"
              data-aj="repos"
              data-ajrepo={repo}
              aria-pressed={S.aj.sec === 'repos' && S.aj.repo === repo}
              onClick={() => openSettings('repos', repo)}
            >
              <i style={{ background: repoColor(repo) }} />
              {repoShort(repo)}
            </button>
          ))}
          {button('exploracion')}
          {button('previews')}
          {button('instalacion')}
          {button('registro')}
        </>
      ) : null}
    </div>
  );
}

// Linear's filter: the current cycle or everything, and a project. Only for
// repos with a Linear key; the cycle is the first one's.
function Scope() {
  const linear = linearRepos();
  if (S.page === 'ajustes' || !linear.length) return <div className="scope" id="scope" hidden />;
  const snap = S.snap!;
  const cycle = linear.find((l) => l.cycle)?.cycle;
  if (!cycle && S.scope === 'cycle') S.scope = 'all';
  const inCycle = snap.items.filter((item) => item.linear?.cycle?.current).length;
  const projects = new Map<string, string>();
  for (const item of snap.items) if (item.linear?.project) projects.set(item.linear.project.id, item.linear.project.name);
  if (S.project && !projects.has(S.project)) projects.set(S.project, 'Proyecto filtrado');
  const scope = (to: 'cycle' | 'all') => () => {
    S.scope = to;
    saveScope();
    changed();
  };
  return (
    <div className="scope" id="scope">
      <div className="lbl">
        <LinearIcon /> Linear{linear[0].workspace ? ` · ${linear[0].workspace}` : ''}
        {linear.some((l) => l.error) ? (
          <>
            {' '}
            · <span className="bad">no se pudo leer</span>
          </>
        ) : (
          ''
        )}
      </div>
      {cycle ? (
        <div className="seg">
          <button data-scope="cycle" aria-pressed={S.scope === 'cycle'} onClick={scope('cycle')}>
            {cycleName(cycle)} · {inCycle}
          </button>
          <button data-scope="all" aria-pressed={S.scope !== 'cycle'} onClick={scope('all')}>
            Todos
          </button>
        </div>
      ) : null}
      <select
        id="proj"
        aria-label="Proyecto de Linear"
        value={S.project}
        onChange={(e) => {
          S.project = e.target.value;
          saveScope();
          changed();
        }}
      >
        <option value="">Todos los proyectos</option>
        {[...projects]
          .sort((a, b) => a[1].localeCompare(b[1], 'es'))
          .map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
      </select>
    </div>
  );
}

function Tree() {
  const words = useWords();
  const snap = S.snap!;
  // The open issues of a workspace's other tracker that ronin doesn't have
  // yet (#501, B6d; #699): in their workspace's first repo, after ronin's,
  // as more of its issues. Read every minute.
  const { data: tracker } = useQuery({ queryKey: TRACKER_KEY, queryFn: readTracker, refetchInterval: 60_000 });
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
    if (S.scope === 'cycle' || S.project) return item.kind === 'issue' && inScope(item);
    return item.listed || S.sel === item.id;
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
      {snap.repos.map((repo) => {
        // A blocked one in its place, with its red dot: no group of its own.
        const items = [...snap.items.filter((item) => item.repo === repo && shown(item)), ...undelegated(repo)];
        return (
          <Fragment key={repo}>
            <div className="grp">
              <span className="sq" style={{ background: repoColor(repo) }} />
              <b>{repoShort(repo)}</b>
              <span className="n">{items.length}</span>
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
            {items.length ? (
              items.map(row)
            ) : (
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
          </Fragment>
        );
      })}
    </div>
  );
}

export function Sidebar() {
  const w = useCommonWords();
  return (
    <aside className="side" aria-label="Trabajo de ronin">
      <WorkspaceMenu />
      <label className="search">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          id="q"
          placeholder={`Buscar un issue (título, número o ${w.change.one})`}
          aria-label="Buscar"
          value={S.q}
          onChange={(e) => {
            S.q = e.target.value;
            changed();
          }}
        />
      </label>
      <Quick />
      <Scope />
      <Tree />
    </aside>
  );
}
