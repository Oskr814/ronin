import { useLayoutEffect, useRef, useState } from 'react';
import { fullTitle, shortKey } from '@apps/dashboard/src/lib/projects.js';
import { useSession } from '@apps/dashboard/src/shell/hooks.js';
import { waitSource, type Ordered, type ProjectPage } from './model.js';
import { graphOf, relatedTo, type GraphLine } from './order-graph.js';

const LANE = 16;
const EDGE = 9;
const NOW: Partial<Record<NonNullable<Ordered['now']>, string>> = { running: 'En curso', queued: 'En cola' };
const x = (lane: number) => EDGE + lane * LANE;
const list = (keys: string[]) =>
  keys
    .map(shortKey)
    .join(', ')
    .replace(/, ([^,]*)$/, ' y $1');

// The order drawn as a git history: a row per issue, joined to what it
// needs, which is always above. Pointing at one leaves only what has to do
// with it; pressing it says why it waits.
export function OrderMap({ p, issues, onFree }: { p: ProjectPage; issues: Ordered[]; onFree?: (issue: Ordered) => void }) {
  const me = useSession().me;
  const { nodes, lines, lanes, loose } = graphOf(issues, p.issues);
  const [hot, setHot] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const box = useRef<HTMLUListElement>(null);
  const [ys, setYs] = useState<number[]>([]);
  const near = hot ? relatedTo(hot, issues) : null;

  // The rows are as tall as their text: the lines go to where each one is.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setYs([...el.children].map((row) => (row as HTMLElement).offsetTop + 17));
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    [...el.children].forEach((row) => watch.observe(row));

    return () => watch.disconnect();
  }, [nodes.length]);

  const path = (l: GraphLine) => {
    const [a, b] = [ys[l.from], ys[l.to]];
    const [from, to] = [x(nodes[l.from].lane), x(l.lane)];
    if (from === to) return `M${from} ${a}V${b}`;
    const turn = Math.min(b, a + 30);
    return `M${from} ${a}C${from} ${a + 18} ${to} ${turn - 18} ${to} ${turn}V${b}`;
  };
  const lit = (l: GraphLine) => near !== null && near.has(nodes[l.from].issue.item) && near.has(nodes[l.to].issue.item);

  return (
    <div className="omap">
      {nodes.length ? (
        <div className="g" onPointerLeave={() => setHot(null)}>
          <svg width={x(lanes - 1) + EDGE} height="100%" aria-hidden="true">
            {ys.length === nodes.length
              ? [...lines]
                  .sort((a, b) => Number(lit(a)) - Number(lit(b)))
                  .map((l) => <path key={`${l.from}-${l.to}`} d={path(l)} className={near ? (lit(l) ? 'lit' : 'dim') : ''} />)
              : null}
            {ys.length === nodes.length
              ? nodes.map((n, i) => (
                  <circle
                    key={n.issue.item}
                    cx={x(n.lane)}
                    cy={ys[i]}
                    r={4.5}
                    className={`${n.outside ? 'out' : n.issue.waits?.length ? 'wait' : 'go'}${near && !near.has(n.issue.item) ? ' dim' : ''}`}
                  />
                ))
              : null}
          </svg>
          <ul ref={box} style={{ paddingLeft: x(lanes - 1) + EDGE + 6 }}>
            {nodes.map(({ issue: i, outside }) => {
              const waits = i.waits ?? [];
              const shown = !outside && waits.length > 0 && open === i.item;
              return (
                <li key={i.item} className={near && !near.has(i.item) ? 'dim' : ''} onPointerEnter={() => setHot(i.item)}>
                  <button
                    className="row"
                    aria-expanded={!outside && waits.length ? shown : undefined}
                    onFocus={() => setHot(i.item)}
                    onBlur={() => setHot(null)}
                    onClick={() => setOpen(shown ? null : i.item)}
                  >
                    <span className={`t${shown ? ' all' : ''}`} {...fullTitle(i.title)}>
                      {i.title}
                    </span>
                    <small>
                      {shortKey(i.key)} ·{' '}
                      {outside
                        ? i.delegated
                          ? 'Ya estaba en curso'
                          : 'Sin delegar'
                        : waits.length
                          ? `Espera a ${list(waits.map((w) => w.key))}`
                          : ((i.now && NOW[i.now]) ?? 'Empieza primero')}
                    </small>
                  </button>
                  {outside
                    ? null
                    : waits.map((w) =>
                        w.against ? (
                          <small key={w.item} className="x">
                            {w.against}
                          </small>
                        ) : null,
                      )}
                  {shown ? (
                    <div className="why-w">
                      {waits.map((w) => (
                        <small key={w.item}>
                          <b>{shortKey(w.key)}</b> {[w.why, waitSource(w, p, me)].filter(Boolean).join(' · ')}
                        </small>
                      ))}
                      {onFree && i.now === 'waiting' ? (
                        <button className="link" onClick={() => onFree(i)}>
                          Empezar sin esperar
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {loose.length ? (
        <div className="loose">
          <small>{loose.length === 1 ? 'No depende de otro' : 'No dependen de otro'}</small>
          <ul>
            {loose.map((i) => (
              <li key={i.item}>
                <span className="t" {...fullTitle(i.title)}>
                  {i.title}
                </span>
                <small>{shortKey(i.key)}</small>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
