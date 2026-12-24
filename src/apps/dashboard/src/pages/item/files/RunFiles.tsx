import { useEffect, useState, type ReactNode } from 'react';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import { Dot, typeName } from '@apps/dashboard/src/lib/runs.js';
import type { RunFilesRead } from '@apps/dashboard/src/lib/run-files.js';
import { specOwnFiles } from '@apps/dashboard/src/lib/item.js';
import { runsOf, type ItemPage } from '../model.js';
import { DraftFiles, type DraftFile } from './LiveFiles.js';
import { SourceSwitch } from './SourceSwitch.js';
import { useRunSource, watchRun } from './run-source.js';
import { useReading, useStay } from './useStay.js';

// Archivos while a run writes code (#1345): what it has changed so far, its
// commits not on the repository yet and what it has without one. Read only:
// it isn't finished, so there's nothing to comment on or mark as viewed.
export function RunFiles({ v, prCount }: { v: ItemPage; prCount: number | null }) {
  const { item } = v;
  const { phase, others } = useRunSource(v);
  const read = v.runFiles!;
  const pr = v.detail?.data?.pr;
  const head = v.files.data?.headSha ?? null;
  const spec = specOwnFiles(item, v.detail?.data) || Boolean(!pr && item.spec);
  useEffect(() => watchRun(item.id, Boolean(pr), head), [item.id, pr, head]);
  const { place, paths } = useReading();
  // Whoever reads a file whose changes the run undid keeps its place.
  const seen = paths.split('\n');
  const kept = read.undone.filter((path) => seen.includes(path));
  useStay(place, `${read.version}:${kept.join()}`);

  if (phase === 'cancelled') return <Cancelled v={v} />;

  const recent = new Set(phase === 'live' ? read.recent : []);
  const files: DraftFile[] = read.files.map((f) => ({
    ...f,
    recent: recent.has(f.path),
    ...(f.loose ? { tag: 'sin commit', tagTitle: 'La corrida todavía no hizo un commit con estos cambios', loose: true } : {}),
  }));
  if (kept.length) {
    files.push(...kept.map((path): DraftFile => ({ path, status: 'modified', additions: 0, deletions: 0, undone: true })));
    files.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  return (
    <DraftFiles
      item={item}
      anchor="files-run"
      base=""
      files={files}
      loading={false}
      empty="Todavía no cambió ningún archivo."
      tool={others && <SourceSwitch item={item} prCount={prCount} spec={spec} run={{ count: read.files.length, going: phase === 'live', shown: true }} />}
      band={files.length > 0 && <Band v={v} read={read} going={phase === 'live'} />}
      none={
        <div className="empty">
          <b>{phase === 'live' ? 'Todavía no cambió ningún archivo' : 'La corrida terminó sin cambiar ningún archivo'}</b>
          {phase === 'live' && <p className="m">ronin está leyendo el código. Lo que escriba aparece aquí solo.</p>}
        </div>
      }
    />
  );
}

function Band({ v, read, going }: { v: ItemPage; read: RunFilesRead; going: boolean }) {
  const w = useWords()(v.item.repo);
  const pr = v.detail?.data?.pr;
  const state = runsOf(v).find((run) => run.runId === read.ended?.runId)?.state;
  if (!going) {
    const how = state && !['ok', 'running'].includes(state) ? 'La corrida terminó con un error.' : 'La corrida terminó.';

    return (
      <BandLine cls="warn">
        <b>{how}</b> Esto es lo último que llevaba. {pr ? `Todavía no está en ${w.change.the}` : `ronin todavía no abrió ${w.change.the}`}.
      </BandLine>
    );
  }

  const loose = read.files.some((f) => f.loose);
  const commits = read.commits ? `${read.commits} ${read.commits === 1 ? 'commit' : 'commits'} sin subir` : '';
  const what = [commits, loose ? 'cambios sin commit' : ''].filter(Boolean).join(' y ');
  const who =
    read.run!.taskType === 'review-pr'
      ? 'La review interna está leyendo estos cambios y todavía puede corregirlos'
      : `Lo que lleva la corrida «${typeName(read.run!.taskType)}»`;

  return (
    <BandLine cls="warn">
      <b>Sin terminar.</b> {who}
      {what ? `: ${what}` : ''}. {pr ? `Todavía no está en ${w.change.the}` : `Todavía no hay ${w.change.one}`}, así que aquí no se comenta.{' '}
      <Ago at={read.at} />
    </BandLine>
  );
}

const BandLine = ({ cls, children }: { cls: 'warn' | 'ok'; children: ReactNode }) => (
  <div className={`lv-band${cls === 'ok' ? ' done' : ''}`}>
    <Dot cls={cls} />
    <span>{children}</span>
  </div>
);

function Ago({ at }: { at: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);

    return () => clearInterval(timer);
  }, []);

  return <span className="ago">Se actualiza sola · hace {Math.max(0, Math.round((Math.max(now, at) - at) / 1000))} s</span>;
}

// Over the pull request's files, for whoever was watching the run.
export function RunDone({ v }: { v: ItemPage }) {
  const w = useWords()(v.item.repo);
  const pr = v.detail?.data?.pr;
  if (!pr) return null;

  return (
    <BandLine cls="ok">
      La corrida terminó. Esto es lo que quedó en {w.change.the} {w.change.ref(pr.number)}.
    </BandLine>
  );
}

function Cancelled({ v }: { v: ItemPage }) {
  const w = useWords()(v.item.repo);
  const error = runsOf(v).find((run) => run.runId === v.runFiles?.ended?.runId)?.error;

  return (
    <div className="doc" id="doc">
      <div className="empty">
        <b>La corrida se canceló sin abrir {w.change.a}</b>
        {error && <p className="m">{error}</p>}
      </div>
    </div>
  );
}
