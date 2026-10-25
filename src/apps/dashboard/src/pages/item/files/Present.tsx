import type { ReactNode } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { making, pct, KIND_NAME, type Presentation, type PresentationRow, type Stop } from './presentation.js';

// What Archivos shows while ronin presents its PR (#479): ronin speaking in
// a balloon next to the lines (or in a column, the Panel mode), the walk on
// the left with the coverage, and above the diff whose words they are.

export type TourMode = 'bubble' | 'panel';

// The toolbar's button: present, or ask for it, or how it's going.
export function PresentButton({ row, stale, presenting, canAsk, asking, start, ask, stop }: {
  row: PresentationRow | null; stale: boolean; presenting: boolean; canAsk: boolean; asking: boolean;
  start(): void; ask(): void; stop(): void;
}) {
  if (presenting) return <button className="btn-s tour-btn on" onClick={stop}>Salir de la presentación <kbd>Esc</kbd></button>;
  if (asking || making(row)) return <span className="tour-making m"><span className="dot live" aria-hidden="true" />{row?.status === 'running' ? 'ronin arma la presentación…' : 'Presentación pedida…'}</span>;
  if (row?.status === 'ready' && row.data) return <button className="btn-s primary tour-btn" title={stale ? 'Es de una versión anterior del PR' : 'Recorrer el cambio con ronin, parte por parte'} onClick={start}>Presentar{stale && <span className="tour-old"> · versión anterior</span>}</button>;
  const failed = row?.status === 'failed';
  return <>
    <button className="btn-s tour-btn" disabled={!canAsk} title={canAsk ? 'ronin recorre el cambio parte por parte; tarda unos minutos' : 'Pedirla necesita el permiso de acciones en el repo'} onClick={ask}>{failed ? 'Volver a presentar' : 'Presentar'}</button>
    {failed && <span className="bad tour-fail" title={row.error ?? ''}>No se pudo presentar{row.error ? `: ${row.error}` : ''}</span>}
  </>;
}

// Above the diff while presenting: whose words they are, and whether the PR moved on.
export function TourBanner({ row, stale, canAsk, redo }: { row: PresentationRow; stale: boolean; canAsk: boolean; redo(): void }) {
  return <div className="tour-banners">
    {stale && <div className="tour-banner stale"><span>Esta presentación es de <b className="mono">{row.headSha.slice(0, 7)}</b>: el PR tiene commits nuevos y algunas líneas pueden no coincidir.</span>{canAsk && <button className="btn-s" onClick={redo}>Rehacer la presentación</button>}</div>}
    <div className={`tour-banner src-${row.source ?? 'reading'}`}>{row.source === 'run'
      ? <span><b>Contada desde las corridas que escribieron el código:</b> las decisiones y lo que se descartó son los que ronin tomó al hacerlo.{row.finishedAt && <span className="m"> · {when(row.finishedAt)}</span>}</span>
      : <span><b>Una lectura de ronin, no la del autor:</b> ronin explica lo que hace el código; las intenciones son de quien lo escribió.{row.finishedAt && <span className="m"> · {when(row.finishedAt)}</span>}</span>}</div>
  </div>;
}

// The walk on the left: the coverage, the files with their parts, and the
// current file's parts, to jump to any of them.
export function TourRail({ p, stops, at, go, mode, setMode, source }: { p: Presentation; stops: Stop[]; at: number; go(i: number): void; mode: TourMode; setMode(m: TourMode): void; source: string | null }) {
  const cur = stops[at];
  const missing = p.lines - p.covered;
  const index = (file: number, part: number) => stops.findIndex((s) => s.file === file && s.part === part);
  return (
    <div className="ftree tour-rail">
      <div className="tour-head">
        <h2>Presentación</h2>
        <span className="seg" role="group" aria-label="Cómo se muestra"><button aria-pressed={mode === 'bubble'} onClick={() => setMode('bubble')}>Globos</button><button aria-pressed={mode === 'panel'} onClick={() => setMode('panel')}>Panel</button></span>
      </div>
      <p className="m tour-src">{at + 1} de {stops.length} · {source === 'run' ? 'desde las corridas' : 'lectura de ronin'}</p>
      <div className="tour-cov"><span>Explica <b>{p.covered} de {p.lines}</b> líneas de código cambiadas{missing > 0 && <> · <span className="bad">{missing} sin explicar</span></>}</span>
        <span className="fprog-bar"><i style={{ width: `${pct(p.covered, p.lines)}%` }} /></span></div>
      <nav className="tour-steps" aria-label="Recorrido">
        <button className={`tour-step${at > 0 ? ' seen' : ''}`} aria-current={cur.file === -1 ? 'step' : undefined} onClick={() => go(0)}><span className="n">·</span><span className="t">De qué se trata</span></button>
        {p.files.map((f, i) => {
          const important = f.parts.filter((x) => x.kind).length;
          const here = cur.file === i;
          return <div key={f.path}>
            <button className={`tour-step${cur.file > i ? ' seen' : ''}`} aria-current={here ? 'step' : undefined} title={f.path} onClick={() => go(index(i, -1))}>
              <span className="n">{i + 1}</span><span className="t"><bdi>{f.path.split('/').pop()}</bdi><span className="kd">{f.parts.length} {f.parts.length === 1 ? 'parte' : 'partes'}{important > 0 && ` · ${important} ${important === 1 ? 'importante' : 'importantes'}`}{f.uncovered.length > 0 && <span className="bad"> · {f.lines - f.covered} sin explicar</span>}</span></span>
            </button>
            {here && <div className="tour-parts">
              <button className="tour-part" aria-current={cur.part === -1 ? 'true' : undefined} onClick={() => go(index(i, -1))}>Resumen del archivo</button>
              {f.parts.map((x, k) => <button key={k} className="tour-part" aria-current={cur.part === k ? 'true' : undefined} onClick={() => go(index(i, k))}>{x.kind && <i className={`kdot k-${x.kind}`} title={KIND_NAME[x.kind]} />}{x.name}</button>)}
            </div>}
          </div>;
        })}
      </nav>
    </div>
  );
}

// What ronin says at a stop: in the balloon, or in the Panel's column.
export function StopTalk({ p, stops, at, repo, balloon, prev, next }: { p: Presentation; stops: Stop[]; at: number; repo: string; balloon: boolean; prev(): void; next(): void }) {
  const s = stops[at];
  const file = s.file >= 0 ? p.files[s.file] : null;
  const part = file && s.part >= 0 ? file.parts[s.part] : null;
  const kind = part?.kind ? KIND_NAME[part.kind] : part ? 'Parte' : file ? 'El archivo' : 'Resumen';
  const title = part ? part.name : file ? file.path.split('/').pop() : 'De qué se trata este PR';
  const where = part ? `${file!.path.split('/').pop()}:${part.from}${part.to !== part.from ? `–${part.to}` : ''}${part.old ? ' (antes)' : ''}` : file?.path;
  const body: ReactNode = part ? <Md text={part.text} repo={repo} />
    : file ? (file.summary ? <Md text={file.summary} repo={repo} /> : <p className="m">ronin no resumió este archivo.</p>)
      : p.summary.map((x, i) => <Md key={i} text={x} repo={repo} />);
  const count = file ? `${s.part + 2}/${file.parts.length + 1} · archivo ${s.file + 1}/${p.files.length}` : `${p.files.length} ${p.files.length === 1 ? 'archivo' : 'archivos'}`;
  const last = at === stops.length - 1;
  return <>
    {balloon && <span className="seal tour-speaker" aria-hidden="true">浪人</span>}
    <div className="tour-meta"><span className={`tour-kind${part?.kind ? ` k-${part.kind}` : ''}`}>{kind}</span><span className="tour-count">{count}</span></div>
    <h3 className={part && !part.kind ? 'small' : ''}>{title}</h3>
    {where && <div className="tour-where mono">{where}</div>}
    <div className="tour-body">{body}</div>
    <div className="tour-nav">
      <button className="btn-s" disabled={at === 0} onClick={prev} aria-label="Anterior">←</button>
      <button className="btn-s primary" onClick={next} aria-label={last ? 'Terminar' : 'Siguiente'}>{last ? 'Terminar' : '→'}</button>
      <span className="m tour-keys"><kbd>←</kbd> <kbd>→</kbd> · <kbd>Esc</kbd></span>
    </div>
  </>;
}
