import type { Exploration } from '@apps/dashboard/src/api.js';
import { type ItemView, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { short } from '@ui/time.js';
import { decisionOf, fichaKey, fichaStatus, type FichaActionId, type FindingCard } from '@apps/dashboard/src/pages/item/fichas.js';
import { Compare } from './Compare.js';
import { Decisions } from './Decisions.js';
import { Diff, diffStat } from './Diff.js';
import { Dot } from './Dot.js';
import { sevClass, sevLabel } from './model.js';
import { Thread } from './Thread.js';
import { Vp } from './Vp.js';
import { githubWebUrl } from '@apps/dashboard/src/lib/github-web.js';

// The finding on the right of the Fichas tab (#93): its banner, what
// happens and what was expected, its screenshots, its proposal and its thread.
export function Ficha({
  v,
  data,
  f,
  shown,
  menu,
  setMenu,
  act,
  toggleLista,
  move,
  undo,
  back,
  antes,
  old,
  setAntes,
  toggleOld,
  zoom,
}: {
  v: ItemView;
  data: Exploration;
  f: FindingCard;
  shown: FindingCard[];
  menu: boolean;
  setMenu: (open: boolean) => void;
  act: (action: FichaActionId) => void;
  toggleLista: () => void;
  move: (delta: number) => void;
  undo: () => void;
  back: () => void;
  antes: number;
  old: boolean;
  setAntes: (k: number) => void;
  toggleOld: () => void;
  zoom: (only: 'despues' | null) => void;
}) {
  const { item } = v;
  const w = useWords()(item.repo);
  const status = fichaStatus(f, data, item.id);
  const idx = shown.findIndex((x) => fichaKey(x) === fichaKey(f));
  // Who decided it in the review, and when (their GitHub login).
  const by = f.revisor ? (
    <>
      {' '}
      <span className="m">
        por {f.revisor}
        {f.revisado ? `, hace ${short(Date.now() - Date.parse(f.revisado))}` : ''}
      </span>
    </>
  ) : null;
  // Decided by the team in ronin, written into the PR when the review is finished (#446).
  const decided = decisionOf(data, f);
  const decidedBy = decided && (
    <>
      {' '}
      <span className="m">
        por {decided.by}, hace {short(Date.now() - Date.parse(decided.at))}
      </span>
    </>
  );
  const banner =
    {
      rechazada:
        decided?.decision === 'rechazar' ? (
          <div className="banner crit">
            <Dot cls="crit" />
            <div>
              <b>Rechazada</b>
              {decidedBy}
              {decided.reason && <p>{decided.reason}</p>}
              <p className="m">
                Se escribe en {w.change.the}, con el motivo en knowledge.md, al finalizar la revisión.{' '}
                <button className="link" data-fundo onClick={undo}>
                  Deshacer
                </button>
              </p>
            </div>
          </div>
        ) : (
          <div className="banner crit">
            <Dot cls="crit" />
            <div>
              <b>Rechazada</b>
              {by}
              {f.motivo && <p>{f.motivo}</p>}
            </div>
          </div>
        ),
      lista:
        decided?.decision === 'aprobar' ? (
          <div className="banner ok">
            <Dot cls="ok" />
            <div>
              <b>Para aprobar</b>
              {decidedBy}
              <p className="m">Se aprueba y abre su issue al finalizar la revisión.</p>
            </div>
          </div>
        ) : null,
      aprobada: (
        <div className="banner ok">
          <Dot cls="ok" />
          <div>
            <b>Aprobada</b>
            {by}
            {f.issue ? (
              <p>
                Issue{' '}
                {typeof f.issue === 'number' ? (
                  <a href={githubWebUrl(`${item.repo}/issues/${f.issue}`)} target="_blank" rel="noopener">
                    #{f.issue}
                  </a>
                ) : (
                  f.issue
                )}
                .
              </p>
            ) : null}
          </div>
        </div>
      ),
      esperando: (
        <div className="banner run">
          <Dot cls="live" />
          <div>
            <b>Esperando a ronin</b>
            <p>Hay un comentario que ronin todavía no respondió. Cuando lo aplique, su respuesta aparece abajo.</p>
          </div>
        </div>
      ),
    }[status as 'rechazada' | 'aprobada' | 'esperando' | 'lista'] ?? null;
  const meta = [
    f.senal && f.senal !== f.gravedad && f.tipo !== 'idea' ? f.senal : '',
    `rol ${f.rol}`,
    f.functionName || f.funcion,
    f.entorno ? 'entorno de dev' : '',
    f.revisor && f.estado === 'propuesto' ? `editada por ${f.revisor}` : '',
  ].filter(Boolean);
  const kinds = [...new Set(f.evidencia.map((e) => e.tipo))].join(', ');
  return (
    <div className="fwrap">
      <div className="fnav">
        <button className="pill fback" onClick={back}>
          ← Fichas
        </button>
        <Decisions repo={item.repo} status={status} menu={menu} setMenu={setMenu} act={act} toggleLista={toggleLista} />
        <span className="m">{idx >= 0 ? `${idx + 1} de ${shown.length}` : ''}</span>
        <button className="pill" disabled={idx <= 0} aria-label="Ficha anterior" onClick={() => move(-1)}>
          ↑
        </button>
        <button className="pill" disabled={idx < 0 || idx >= shown.length - 1} aria-label="Ficha siguiente" onClick={() => move(1)}>
          ↓
        </button>
      </div>
      <div className="fmeta">
        <span className="id">{f.id}</span>
        <span className={`sev ${sevClass(f)}`}>{sevLabel(f)}</span>
        <Vp v={f.viewport} />
        {meta.map((m, i) => (
          <span key={i}>{m}</span>
        ))}
        <a className="link fgh" href={f.url} target="_blank" rel="noopener">
          archivo ↗
        </a>
      </div>
      <h2 className="ftitle">{f.titulo}</h2>
      {banner}
      {(f.observado || f.esperado) && (
        <div className="obs">
          {f.observado && (
            <div>
              <h3>Qué pasa</h3>
              <Md text={f.observado} repo={item.repo} />
            </div>
          )}
          {f.esperado && (
            <div className="exp">
              <h3>Qué se esperaba</h3>
              <Md text={f.esperado} repo={item.repo} />
            </div>
          )}
        </div>
      )}
      <Compare f={f} antes={antes} old={old} setAntes={setAntes} toggleOld={toggleOld} zoom={zoom} />
      <div className="prop">
        <h3>Propuesta</h3>
        <Md text={f.propuesta} repo={item.repo} />
      </div>
      {f.pasos.length > 0 && (
        <details className="sec">
          <summary>
            <h3>Cómo reproducirlo</h3>
            <span className="m">
              {f.pasos.length} {f.pasos.length === 1 ? 'paso' : 'pasos'}
            </span>
          </summary>
          <ol className="in">
            {f.pasos.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ol>
        </details>
      )}
      {f.evidencia.length > 0 && (
        <details className="sec">
          <summary>
            <h3>Evidencia</h3>
            <span className="m">{kinds}</span>
          </summary>
          <div className="in">
            {f.evidencia.map((e, i) => (
              <div className="ev-row" key={i}>
                <span className="k">{e.tipo}</span>
                <span className="v">{e.detalle}</span>
              </div>
            ))}
          </div>
        </details>
      )}
      {f.parche && (
        <details className="sec">
          <summary>
            <h3>Cambio borrador del después</h3>
            <span className="m">{diffStat(f.parche)}</span>
          </summary>
          <div className="in">
            <Diff patch={f.parche} />
          </div>
        </details>
      )}
      <Thread v={v} data={data} f={f} />
    </div>
  );
}
