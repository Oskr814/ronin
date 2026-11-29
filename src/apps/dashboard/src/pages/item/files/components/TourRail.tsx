import type { TourMode } from '../prefs.js';
import { pct, KIND_NAME, type Presentation, type Stop } from '../presentation.js';

// The walk on the left: the coverage, the files with their parts, and the
// current file's parts, to jump to any of them.
export function TourRail({
  p,
  stops,
  at,
  go,
  mode,
  setMode,
  source,
  reviewed,
}: {
  p: Presentation;
  stops: Stop[];
  at: number;
  go(i: number): void;
  mode: TourMode;
  setMode(m: TourMode): void;
  source: string | null;
  reviewed: Set<string>;
}) {
  const cur = stops[at];
  const parts = p.files.reduce((n, f) => n + f.parts.length, 0);
  const convinced = p.files.reduce((n, f) => n + f.parts.filter((_, k) => reviewed.has(`${f.path}#${k}`)).length, 0);
  const missing = p.lines - p.covered;
  const index = (file: number, part: number) => stops.findIndex((s) => s.file === file && s.part === part);
  return (
    <div className="ftree tour-rail">
      <div className="tour-head">
        <h2>Presentación</h2>
        <span className="seg" role="group" aria-label="Cómo se muestra">
          <button aria-pressed={mode === 'bubble'} onClick={() => setMode('bubble')}>
            Globos
          </button>
          <button aria-pressed={mode === 'panel'} onClick={() => setMode('panel')}>
            Panel
          </button>
        </span>
      </div>
      <p className="m tour-src">
        {at + 1} de {stops.length} · {source === 'run' ? 'desde las corridas' : 'lectura de ronin'}
      </p>
      <div className="tour-cov">
        <span>
          Explica{' '}
          <b>
            {p.covered} de {p.lines}
          </b>{' '}
          líneas de código cambiadas
          {missing > 0 && (
            <>
              {' '}
              · <span className="bad">{missing} sin explicar</span>
            </>
          )}
        </span>
        <span className="fprog-bar">
          <i style={{ width: `${pct(p.covered, p.lines)}%` }} />
        </span>
        {convinced > 0 && (
          <span className="m">
            Te convencen {convinced} de {parts} partes
          </span>
        )}
      </div>
      <nav className="tour-steps" aria-label="Recorrido">
        <button className={`tour-step${at > 0 ? ' seen' : ''}`} aria-current={cur.file === -1 ? 'step' : undefined} onClick={() => go(0)}>
          <span className="n">·</span>
          <span className="t">De qué se trata</span>
        </button>
        {p.files.map((f, i) => {
          const important = f.parts.filter((x) => x.kind).length;
          const here = cur.file === i;
          return (
            <div key={f.path}>
              <button
                className={`tour-step${cur.file > i ? ' seen' : ''}`}
                aria-current={here ? 'step' : undefined}
                title={f.path}
                onClick={() => go(index(i, -1))}
              >
                <span className="n">{i + 1}</span>
                <span className="t">
                  <bdi>{f.path.split('/').pop()}</bdi>
                  <span className="kd">
                    {f.parts.length} {f.parts.length === 1 ? 'parte' : 'partes'}
                    {important > 0 && ` · ${important} ${important === 1 ? 'importante' : 'importantes'}`}
                    {f.uncovered.length > 0 && <span className="bad"> · {f.lines - f.covered} sin explicar</span>}
                  </span>
                </span>
              </button>
              {here && (
                <div className="tour-parts">
                  <button className="tour-part" aria-current={cur.part === -1 ? 'true' : undefined} onClick={() => go(index(i, -1))}>
                    Resumen del archivo
                  </button>
                  {f.parts.map((x, k) => (
                    <button key={k} className="tour-part" aria-current={cur.part === k ? 'true' : undefined} onClick={() => go(index(i, k))}>
                      {x.kind && <i className={`kdot k-${x.kind}`} title={KIND_NAME[x.kind]} />}
                      {x.name}
                      {reviewed.has(`${f.path}#${k}`) && (
                        <span className="tour-ck" title="Te convence">
                          ✓
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>
    </div>
  );
}
