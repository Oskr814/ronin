import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { ApiError } from '@apps/dashboard/src/api.js';
import { fichaOf, type ItemView, showFicha, useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { isMobile } from '@apps/dashboard/src/lib/format.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import {
  decisionOf,
  FICHA_DOT,
  FICHA_GROUPS,
  fichaKey,
  fichaStatus,
  listas,
  postDecision,
  setLista,
  useExploration,
  visibleFichas,
  type FichaActionId,
  type FichaAsked,
  type FichaFilter,
} from './findingCards.js';
import { Dot } from './components/Fichas/Dot.js';
import { Ficha } from './components/Fichas/Ficha.js';
import { Lightbox } from './components/Fichas/Lightbox.js';
import { sevClass, sevLabel } from './components/Fichas/model.js';
import { Vp } from './components/Fichas/Vp.js';

// An exploration PR's Fichas tab (#93): the findings the PR brings, a list
// on the left and the finding on the right (one after the other on a
// phone), with its screenshots, its proposal and its thread.

const TALK_ICON = (
  <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true">
    <path d="M1 1.5h9v6H4.5L2 9.8V7.5H1z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
  </svg>
);

// Which screenshot of the before is shown, and whether the after shown is
// the one before ronin redid it, by finding. Kept while the person is elsewhere.
type Shots = { antes: Record<string, number>; oldAfter: string[] };

// What the page asks of its Fichas tab: the keys it hands it (j, k, a, c, r).
export type FichaKeys = MutableRefObject<((key: string) => void) | null>;

export function Fichas({ v, ask, keys }: { v: ItemView; ask: (asked: FichaAsked) => void; keys: FichaKeys }) {
  const id = v.item.id;
  const { data, error } = useExploration(id, true);
  const queryClient = useQueryClient();
  const session = useSession();
  const shell = useShell();
  const w = useWords()(v.item.repo);
  const [filter, setFilter] = useViewState<FichaFilter>('fichas:filter', { tipo: 'todas', vp: 'todos' });
  const [shots, setShots] = useViewState<Shots>('fichas:shots', { antes: {}, oldAfter: [] });
  const [sel, setSel] = useState(() => fichaOf(id));
  const [menu, setMenu] = useState(false);
  const [lightbox, setLightbox] = useState<{ ficha: string; antes: number; only: 'despues' | null } | null>(null);
  // A finding marked to approve (or not) changes its group: drawn again.
  const [, setMarks] = useState(0);
  const detailRef = useRef<HTMLDivElement>(null);
  const picked = useRef(false);

  const shown = data ? visibleFichas(data, id, filter) : [];
  const f = data ? (shown.find((x) => fichaKey(x) === sel.ficha) ?? data.fichas.find((x) => fichaKey(x) === sel.ficha) ?? shown[0]) : undefined;

  // What was clicked in the tab lets go of the focus, as when the tab was
  // drawn again from scratch on each change.
  const letGo = () => {
    const el = document.activeElement as HTMLElement | null;
    if (el?.closest('.doc.review') && el.tagName === 'BUTTON') el.blur();
  };
  const select = (key: string) => {
    letGo();
    showFicha(id, key, true);
    setSel({ ficha: key, open: true });
    picked.current = true;
  };
  // A finding picked starts at its top, its row in sight.
  useLayoutEffect(() => {
    if (!picked.current) return;
    picked.current = false;
    if (detailRef.current) detailRef.current.scrollTop = 0;
    if (isMobile()) scrollTo(0, 0);
    document.querySelector('.frow[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  });
  // Another finding shown (picked, or the filters left the one before out) starts at its top.
  const current = f ? fichaKey(f) : '';
  const shownBefore = useRef(current);
  useLayoutEffect(() => {
    if (shownBefore.current === current) return;
    shownBefore.current = current;
    if (detailRef.current) detailRef.current.scrollTop = 0;
  });
  const move = (delta: number) => {
    if (!data?.fichas.length) return;
    const i = shown.findIndex((x) => f && fichaKey(x) === fichaKey(f));
    const next = shown[Math.max(0, Math.min(shown.length - 1, i + delta))];
    if (next) select(fichaKey(next));
  };
  const toggleLista = () => {
    if (!data || !f) return;
    const status = fichaStatus(f, data, id);
    if (status === 'esperando') return;
    letGo();
    if (data.decisiones) decideOn(fichaKey(f), status === 'lista' ? null : 'aprobar');
    else setLista(id, fichaKey(f), status !== 'lista');
    setMarks((n) => n + 1);
    if (status === 'decidir') {
      // On to the next one still to decide.
      const next = visibleFichas(data, id, filter).find((x) => fichaStatus(x, data, id) === 'decidir');
      if (next) select(fichaKey(next));
    }
  };
  // Kept in ronin (#446): on the page at once, for everyone; back as it was if it doesn't go.
  const decideOn = (ficha: string, decision: 'aprobar' | null) => {
    postDecision(queryClient, id, ficha, decision, session.me).catch((e: Error) => {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      shell.toast(`No se pudo: ${e.message}`);
    });
  };
  // What this browser marked before the marks were shared: handed to ronin
  // once, the ones still undecided, and forgotten here.
  const handedOver = useRef(false);
  useEffect(() => {
    if (!data?.decisiones || handedOver.current) return;
    handedOver.current = true;
    const mine = listas(id);
    if (!mine.size) return;
    for (const key of mine) {
      const card = data.fichas.find((x) => fichaKey(x) === key);
      if (card && card.estado === 'propuesto' && !decisionOf(data, card)) decideOn(key, 'aprobar');
      setLista(id, key, false);
    }
  });
  const act = (action: FichaActionId) => {
    if (!f) return;
    setMenu(false);
    ask({ action, ficha: { key: fichaKey(f), id: f.id, titulo: f.titulo } });
  };

  // The keys the page hands the tab: j/k go through the findings, a marks
  // one as looked at, c and r open the dialog (when its button is there).
  keys.current = (key) => {
    if (key === 'j' || key === 'k') move(key === 'j' ? 1 : -1);
    else if (key === 'a') toggleLista();
    else if (document.querySelector(`[data-fact="${key === 'c' ? 'cambios' : 'rechazar'}"]`)) act(key === 'c' ? 'cambios' : 'rechazar');
  };
  useEffect(
    () => () => {
      keys.current = null;
    },
    [keys],
  );

  // The menu closes on a click elsewhere, or with Escape.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  if (!data)
    return (
      <div className="doc" id="doc">
        <div className="empty">{error ? `No se pudieron leer las fichas: ${error.message}` : 'Leyendo las fichas…'}</div>
      </div>
    );
  if (!data.fichas.length)
    return (
      <div className="doc" id="doc">
        <div className="empty">
          <b>{capital(w.change.the)} no trae fichas nuevas</b>
          {data.error ? data.error : 'Solo cambia el inventario o el registro de corridas.'}
        </div>
      </div>
    );

  const reviewed = data.fichas.filter((x) => fichaStatus(x, data, id) !== 'decidir').length;
  const chip = (key: keyof FichaFilter, value: string, label: string) => (
    <button
      className="fchip"
      aria-pressed={filter[key] === value}
      onClick={() => {
        letGo();
        setFilter({ ...filter, [key]: value });
      }}
    >
      {label}
    </button>
  );
  const groups = FICHA_GROUPS.map(([k, label]) => {
    const rows = shown.filter((x) => fichaStatus(x, data, id) === k);
    if (!rows.length) return null;
    return [
      <div className="fgrp" key={k}>
        <span>{label}</span>
        <span>{rows.length}</span>
      </div>,
      ...rows.map((x) => (
        <button
          key={fichaKey(x)}
          className={`frow${k === 'rechazada' ? ' rej' : ''}`}
          aria-current={Boolean(f && fichaKey(x) === fichaKey(f))}
          onClick={() => select(fichaKey(x))}
        >
          <Dot cls={FICHA_DOT[k]} />
          <span className="tl">{x.titulo}</span>
          <span className="sub">
            <span className="id">{x.id}</span>
            <span className={`sev ${sevClass(x)}`}>{sevLabel(x)}</span>
            <Vp v={x.viewport} />
            {x.comments.length > 0 && (
              <span className="vp">
                {TALK_ICON}
                {x.comments.length}
              </span>
            )}
          </span>
        </button>
      )),
    ];
  }).filter(Boolean);
  const shotsOf = { antes: (key: string) => shots.antes[key] ?? 0, old: (key: string) => shots.oldAfter.includes(key) };
  return (
    <div className={`doc review${sel.open ? ' open' : ''}`} id="doc" data-key={`${id}:fichas`}>
      <div className="flist">
        <div className="fprog">
          <span className="fprog-bar">
            <i style={{ width: `${(reviewed / data.fichas.length) * 100}%` }} />
          </span>
          Revisadas {reviewed} de {data.fichas.length}
        </div>
        <div className="filters">
          {chip('tipo', 'todas', 'Todas')}
          {chip('tipo', 'hallazgo', 'Hallazgos')}
          {chip('tipo', 'idea', 'Ideas')}
          <span className="gap" />
          {chip('vp', 'todos', 'Todos')}
          {chip('vp', 'desktop', 'Desktop')}
          {chip('vp', 'mobile', 'Mobile')}
        </div>
        <div className="frows" id="frows">
          {groups.length ? groups : <p className="none">Ninguna ficha con esos filtros.</p>}
        </div>
        {data.runs.length > 0 && (
          <div className="fruns">
            Corridas:{' '}
            {data.runs.map((run, i) => (
              <span key={run.id}>
                {i > 0 && ', '}
                <a href={run.url} target="_blank" rel="noopener">
                  {run.id}
                </a>
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="fdetail" id="fdetail" ref={detailRef} data-current={f ? fichaKey(f) : ''}>
        {f && (
          <Ficha
            v={v}
            data={data}
            f={f}
            shown={shown}
            menu={menu}
            setMenu={setMenu}
            act={act}
            toggleLista={toggleLista}
            move={move}
            undo={() => decideOn(fichaKey(f), null)}
            back={() => {
              letGo();
              showFicha(id, null, false);
              setSel({ ...sel, open: false });
            }}
            antes={shotsOf.antes(fichaKey(f))}
            old={shotsOf.old(fichaKey(f))}
            setAntes={(k) => letGo() ?? setShots({ ...shots, antes: { ...shots.antes, [fichaKey(f)]: k } })}
            toggleOld={() =>
              letGo() ??
              setShots({
                ...shots,
                oldAfter: shots.oldAfter.includes(fichaKey(f)) ? shots.oldAfter.filter((x) => x !== fichaKey(f)) : [...shots.oldAfter, fichaKey(f)],
              })
            }
            zoom={(only) => setLightbox({ ficha: fichaKey(f), antes: shots.antes[fichaKey(f)] ?? 0, only })}
          />
        )}
      </div>
      {lightbox && <Lightbox data={data} lb={lightbox} set={setLightbox} old={shotsOf.old(lightbox.ficha)} />}
    </div>
  );
}
