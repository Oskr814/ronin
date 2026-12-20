import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { fileAnchor } from '../diff.js';
import { toolbarHeight } from '../toolbarHeight.js';
import { isDone, KIND_NAME, type Finding } from './model.js';

// The bar on the right of the diffs is their scroll (#1149, part 2), as an
// editor's ruler: a box for what's in view, that can be dragged, and a click
// on the bar goes there. Each finding is a stripe of its kind's color at its
// height, lit while it's on screen; an open GitHub conversation, a short
// gray one. A finding or a conversation whose card isn't drawn yet stands at
// its file's card.

export interface RailThread {
  id: string;
  path: string;
  line: number | null;
}

interface Props {
  findings: Finding[];
  threads: RailThread[];
  go(f: Finding): void;
  goThread(t: RailThread): void;
}

interface Tick {
  key: string;
  top: number;
  cls: string;
  title: string;
  lit: boolean;
  go(): void;
}

interface Drawn {
  ticks: Tick[];
  top: number;
  height: number;
  thumb: { top: number; height: number } | null;
}

const list = () => document.getElementById('fdiffs');
const fileName = (path: string) => path.split('/').pop() ?? path;

// The rail's scale: the list's whole height on the rail's.
function scale(el: HTMLElement) {
  const tool = toolbarHeight(el);
  const h = el.clientHeight - tool;
  const total = Math.max(el.scrollHeight - tool, 1);
  const rect = el.getBoundingClientRect();
  const base = rect.top - el.scrollTop + tool;

  return { tool, h, total, view: h, y: (node: Element) => ((node.getBoundingClientRect().top - base) / total) * h, top: rect.top + tool, bottom: rect.bottom };
}

export function Rail({ findings, threads, go, goThread }: Props) {
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const live = useRef({ findings, threads, go, goThread });
  live.current = { findings, threads, go, goThread };

  const measure = () => {
    const el = list();
    if (!el) return;

    const s = scale(el);
    const at = (node: Element | null) => {
      if (!node) return null;

      const r = node.getBoundingClientRect();

      return { top: Math.round(s.y(node)), lit: r.bottom > s.top && r.top < s.bottom };
    };
    const ticks: Tick[] = [];
    const { findings, threads } = live.current;
    for (const t of threads) {
      const p = at(document.querySelector(`[data-thread="${CSS.escape(t.id)}"]`) ?? document.getElementById(fileAnchor(t.path)));
      if (p)
        ticks.push({
          key: `t${t.id}`,
          ...p,
          cls: 'talk',
          title: `Conversación abierta · ${fileName(t.path)}${t.line ? `:${t.line}` : ''}`,
          go: () => live.current.goThread(t),
        });
    }
    for (const f of findings) {
      const p = at(document.getElementById(`fx-${f.id}`) ?? document.getElementById(fileAnchor(f.path)));
      const off = isDone(f) || f.status === 'stale';
      if (p)
        ticks.push({
          key: f.id,
          ...p,
          cls: `fxk-${f.kind}${off ? ' off' : ''}`,
          title: `${KIND_NAME[f.kind]} · ${fileName(f.path)}:${f.lineFrom}`,
          go: () => live.current.go(f),
        });
    }
    const real = (s.view / s.total) * s.h;
    const height = Math.max(4, real);
    const top = Math.min(Math.max((el.scrollTop / s.total) * s.h - (height - real) / 2, 0), s.h - height);
    const next: Drawn = { ticks, top: s.tool, height: s.h, thumb: s.total <= s.view ? null : { top, height } };
    setDrawn((was) => (was && same(was, next) ? was : next));
  };
  const later = () => {
    if (frame.current) return;

    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      measure();
    });
  };

  // Again on scrolling, on the list or its cards changing size, and on each drawing of the page.
  useLayoutEffect(later);
  useEffect(() => {
    const el = list();
    if (!el) return;

    el.addEventListener('scroll', later, { passive: true });
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    sized?.observe(el);
    const cards = el.querySelector('.fcards');
    if (cards) sized?.observe(cards);

    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      el.removeEventListener('scroll', later);
      sized?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dragging the box, or pressing the bar, moves the list; a stripe goes to its finding.
  const drag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = list();
    const rail = bar.current;
    const thumb = rail?.querySelector<HTMLElement>('.fxthumb');
    if (e.button !== 0 || !el || !rail || (e.target as Element).closest('[data-tick]')) return;

    const s = scale(el);
    const th = thumb?.offsetHeight ?? 0;
    const r = rail.getBoundingClientRect();
    const grab = thumb && e.target === thumb ? e.clientY - thumb.getBoundingClientRect().top : th / 2;
    const move = (ev: PointerEvent | ReactPointerEvent) => {
      const pos = ev.clientY - r.top - grab + th / 2;
      el.scrollTop = Math.min(Math.max((pos / s.h) * s.total - s.view / 2, 0), s.total - s.view);
    };
    move(e);
    rail.classList.add('drag');
    const up = () => {
      rail.classList.remove('drag');
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    e.preventDefault();
  };

  return (
    <div className="fxrail" ref={bar} style={drawn ? { top: drawn.top } : undefined} onPointerDown={drag} aria-hidden="true">
      {drawn?.thumb && <div className="fxthumb" style={{ height: drawn.thumb.height, transform: `translateY(${drawn.thumb.top}px)` }} />}
      {drawn?.ticks.map((t) => (
        <button
          key={t.key}
          type="button"
          data-tick
          className={`${t.cls}${t.lit ? ' lit' : ''}`}
          style={{ top: t.top }}
          title={t.title}
          tabIndex={-1}
          onClick={t.go}
        />
      ))}
    </div>
  );
}

function same(a: Drawn, b: Drawn): boolean {
  if (a.top !== b.top || a.height !== b.height || a.thumb?.top !== b.thumb?.top || a.thumb?.height !== b.thumb?.height) return false;
  if (a.ticks.length !== b.ticks.length) return false;

  return a.ticks.every((t, i) => t.key === b.ticks[i].key && t.top === b.ticks[i].top && t.lit === b.ticks[i].lit && t.cls === b.ticks[i].cls);
}
