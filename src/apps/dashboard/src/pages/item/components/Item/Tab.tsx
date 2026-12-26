import { specOwnFiles } from '@apps/dashboard/src/lib/item.js';
import { Suspense, useEffect, type MutableRefObject } from 'react';
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { Skeleton } from '@apps/dashboard/src/lib/runs.js';
import { wholeOf } from '@apps/dashboard/src/shell/state.js';
import { lazyNamed } from '@apps/dashboard/src/shell/lazy.js';
import { DocPage } from '@apps/dashboard/src/pages/item/Doc.js';
import type { FichaKeys } from '@apps/dashboard/src/pages/item/Fichas.js';
import type { FichaAsked } from '@apps/dashboard/src/pages/item/findingCards.js';
import type { FilesKeys } from '@apps/dashboard/src/pages/item/files/Files.js';
import { LiveFiles } from '@apps/dashboard/src/pages/item/files/LiveFiles.js';
import { RunFiles } from '@apps/dashboard/src/pages/item/files/RunFiles.js';
import { chooseRun, forgetRun, settleRun, useRunSource } from '@apps/dashboard/src/pages/item/files/run-source.js';
import { useFilesSource } from '@apps/dashboard/src/pages/item/files/SourceSwitch.js';
import { reloadFiles, type FilesRead } from '@apps/dashboard/src/pages/item/files/model.js';
import { SpecFiles } from '@apps/dashboard/src/pages/item/files/SpecFiles.js';
import { Slices } from '@apps/dashboard/src/pages/item/components/Doc/Slices.js';
import { SpecDraft } from '@apps/dashboard/src/pages/item/SpecDraft.js';
import { CommitFiles } from '@apps/dashboard/src/pages/item/files/CommitFiles.js';
import { takeAddressCommit, useChosenCommit, useCommits } from '@apps/dashboard/src/pages/item/files/commits.js';
import type { Action, ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { History } from '@apps/dashboard/src/pages/item/components/Runs/History.js';
import { Transcript } from '@apps/dashboard/src/pages/item/components/Runs/Transcript.js';
import type { Review } from '@apps/dashboard/src/pages/item/Review.js';
import { DocBar } from './DocBar.js';
import { ClosedLinked, LinkedPrList, LinkedPrTab } from './LinkedPrs.js';

// Archivos, the fichas and an exploration's tabs, each when it's first shown (#504).
const Files = lazyNamed(() => import('@apps/dashboard/src/pages/item/files/Files.js'), 'Files');
const Fichas = lazyNamed(() => import('@apps/dashboard/src/pages/item/Fichas.js'), 'Fichas');
const ExplorationInventory = lazyNamed(() => import('@apps/dashboard/src/pages/explorations/Inventory.js'), 'ExplorationInventory');
const ExplorationRuns = lazyNamed(() => import('@apps/dashboard/src/pages/explorations/Runs.js'), 'ExplorationRuns');

// The tab shown, under its row.
export function Tab({
  v,
  files,
  review,
  keys,
  ask,
  fichaKeys,
  cancel,
  pick,
}: {
  v: ItemPage;
  files: UseQueryResult<FilesRead>;
  review: Review;
  keys: MutableRefObject<FilesKeys | null>;
  ask: (asked: FichaAsked) => void;
  fichaKeys: FichaKeys;
  // Cancelar la corrida, in Corridas (#1192).
  cancel?: Action;
  pick: (action: Action) => void;
}) {
  const d = v.detail?.data;
  // A live edit session's changes (#752), or the PR's.
  const source = useFilesSource(v.item);
  // One of its PR's commits, or the ones not sent yet (#946).
  const commits = useCommits(v.item.id, v.doc === 'files' && Boolean(v.detail?.data?.pr) && !specOwnFiles(v.item, v.detail?.data));
  const commit = useChosenCommit(v.item.id, commits.data);
  // A link that asks for a commit (the chat's, the preview's «Ver»).
  useEffect(() => takeAddressCommit(v.item.id), [v.item.id]);
  // The run going on (#1345): who reads the pull request when it starts stays there.
  const run = useRunSource(v);
  const inFiles = v.doc === 'files';
  const known = v.runs !== null && (Boolean(v.runFiles) || !v.runs.some((r) => r.state === 'running'));
  const reading = inFiles && known && run.others && !run.shown && run.phase !== 'done';
  useEffect(() => {
    if (reading) chooseRun(v.item.id, 'pr');
  }, [reading, v.item.id]);
  useEffect(() => (inFiles ? () => forgetRun(v.item.id) : undefined), [inFiles, v.item.id]);
  // What it left is on the pull request: shown without Recargar.
  const qc = useQueryClient();
  useEffect(() => {
    if (run.phase !== 'done') return;

    settleRun(v.item.id);
    reloadFiles(qc, v.item.id);
  }, [run.phase, qc, v.item.id]);
  const runOption = run.phase === 'live' || run.phase === 'ended' ? { count: v.runFiles!.files.length, going: run.phase === 'live', shown: false } : null;
  // Its runs are ronin's: a transcript doesn't wait for GitHub.
  if (!d && v.view === 'tx') return <Transcript v={v} tab cancel={cancel} pick={pick} />;
  if (!d)
    return (
      <div className="doc" id="doc">
        {v.detail?.error ? (
          <>
            <div className="empty">No se pudo leer de GitHub: {v.detail.error}</div>
            {/* Its runs are ronin's, not GitHub's: they show without its tabs. */}
            <History v={v} tab />
          </>
        ) : (
          <Skeleton kind="ficha" label="Cargando de GitHub…" />
        )}
      </div>
    );
  const cur = v.doc!;
  let body;
  const loading = (
    <div className="doc" id="doc">
      <Skeleton kind="list" />
    </div>
  );
  const changes = (
    <Suspense key="files" fallback={loading}>
      <Files v={v} q={files} review={review} keys={keys} />
    </Suspense>
  );
  // A file shown whole (#1146) goes first: its address may arrive while something else is shown.
  if (cur === 'spec') body = <SpecDraft item={v.item} parts={<Slices item={v.item} />} />;
  else if (cur === 'files' && wholeOf(v.item.id) && d.pr) body = changes;
  else if (cur === 'files' && run.shown) body = <RunFiles v={v} prCount={d.pr ? (v.files.data?.count ?? d.pr.changedFiles ?? null) : null} />;
  else if (cur === 'files' && ((!d.pr && v.item.spec) || specOwnFiles(v.item, d))) body = <SpecFiles item={v.item} run={runOption} />;
  else if (cur === 'files' && source === 'live') body = <LiveFiles item={v.item} prCount={v.files.data?.count ?? d.pr?.changedFiles ?? null} />;
  else if (cur === 'files' && commit && commits.data) body = <CommitFiles item={v.item} view={commits.data} refName={commit} />;
  else if (cur === 'files') body = changes;
  else if (cur === 'fichas')
    body = (
      <Suspense key={cur} fallback={loading}>
        <Fichas v={v} ask={ask} keys={fichaKeys} />
      </Suspense>
    );
  else if (cur === 'corridas' && !v.exploration && v.view === 'tx') body = <Transcript v={v} tab cancel={cancel} pick={pick} />;
  else if (cur === 'corridas' && !v.exploration)
    body = (
      <div className="doc" id="doc" key={cur}>
        <History v={v} tab />
      </div>
    );
  else if ((cur === 'corridas' || cur === 'inventario') && v.exploration) {
    const { repo, app } = v.exploration;
    body = (
      <div className="doc" id="doc" key={cur}>
        {cur === 'corridas' && v.runs?.length ? <History v={v} tab /> : null}
        <div className="xpl-doc">
          <Suspense fallback={<Skeleton kind="list" />}>
            {cur === 'corridas' ? <ExplorationRuns repo={repo} app={app} /> : <ExplorationInventory repo={repo} app={app} />}
          </Suspense>
        </div>
      </div>
    );
  } else if (cur === 'prs' || cur.startsWith('pr:')) {
    // The changes linked by hand (#956): one in its tab, or the list of them.
    const linked = d.linked ?? [];
    const one = linked.find((p) => `pr:${p.number}` === cur);
    body = (
      <div className="doc" id="doc" key={cur}>
        {one ? <LinkedPrTab item={v.item} pr={one} /> : <LinkedPrList item={v.item} linked={linked} />}
      </div>
    );
  } else
    body = (
      <div className="doc" id="doc" key={cur}>
        <DocPage item={v.item} d={d} tab={cur === 'issue' ? 'issue' : 'pr'} />
        {cur === 'issue' && <ClosedLinked item={v.item} linked={d.linked ?? []} />}
      </div>
    );
  return (
    <>
      <DocBar v={v} />
      {body}
    </>
  );
}
