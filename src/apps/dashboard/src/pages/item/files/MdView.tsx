import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useMarkdown } from '@apps/dashboard/src/shell/hooks.js';
import { itemParam } from '../model.js';
import { panZoomFigure } from './mermaid-view.js';
import { CommentCard, CommentMenu, type MenuAt } from './DraftComments.js';
import { diffLines, lineOfQuote, startComment, useDraftComments, whereInView } from '@apps/dashboard/src/lib/draft-comments.js';

// A Markdown file in Archivos, rendered (#772): its text as the page shows
// it, Mermaid diagrams drawn, as GitHub's rich diff does. Like GitHub, the
// diff shows first: «Vista» renders it, per file, while the page is open.

export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

type Mode = 'view' | 'code';
const modes = new Map<string, Mode>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

// How the file shows: `key` is the item's and the file's.
export function useMdMode(key: string): [Mode, (mode: Mode) => void] {
  const mode = useSyncExternalStore(subscribe, () => modes.get(key) ?? 'code');

  return [
    mode,
    (next) => {
      modes.set(key, next);
      for (const fn of listeners) fn();
    },
  ];
}

export function MdToggle({ mode, set }: { mode: Mode; set: (mode: Mode) => void }) {
  return (
    <span className="seg md-mode" role="group" aria-label="Cómo verlo">
      <button aria-pressed={mode === 'view'} onClick={() => set('view')}>
        Vista
      </button>
      <button aria-pressed={mode === 'code'} onClick={() => set('code')}>
        Código
      </button>
    </span>
  );
}

let mermaidLoaded: Promise<typeof import('mermaid').default> | null = null;
let drawn = 0;

// Loaded the first time a diagram shows, with the page's theme.
function mermaid() {
  mermaidLoaded ??= import('mermaid').then((m) => m.default);
  return mermaidLoaded;
}

// Each ```mermaid block of the rendered text, as its diagram; one that
// doesn't parse stays as its code, with why.
async function drawDiagrams(root: HTMLElement): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>('pre > code.language-mermaid')];
  if (!blocks.length) return;
  const m = await mermaid();
  // SVG text, not HTML labels: the page's Markdown styles would reach those and cut them.
  // dagre and not elk, Mermaid's default, which isn't in the bundle (without-elk.ts).
  m.initialize({
    layout: 'dagre',
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    theme: document.documentElement.dataset.theme === 'light' ? 'default' : 'dark',
  });
  for (const code of blocks) {
    const pre = code.parentElement!;
    if (!pre.isConnected) continue;
    try {
      const { svg } = await m.render(`mmd-${++drawn}`, code.textContent ?? '');
      const holder = document.createElement('div');
      holder.innerHTML = svg;
      const drawnSvg = holder.querySelector('svg');
      const [, , w, h] = (drawnSvg?.getAttribute('viewBox') ?? '').split(/\s+/).map(Number);
      if (!drawnSvg || !(w! > 0) || !(h! > 0)) throw new Error('el diagrama salió sin tamaño');
      // To look around: zoom, pan, full screen.
      pre.replaceWith(panZoomFigure(drawnSvg, { w: w!, h: h! }));
    } catch (error) {
      pre.classList.add('mmd-bad');
      pre.title = `No se pudo dibujar el diagrama: ${(error as Error).message.split('\n')[0]}`;
    }
  }
}

// The blocks a comment can be on (#772), in document order: a diagram or a
// code block is commented from Código.
const BLOCKS = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, table';

// What was selected in the rendered text: its block, by its order, and
// where it is on the page.
export interface MdSelection {
  block: number;
  el: Element;
  quote: string;
  rect: DOMRect;
}

// `onSelect`: the text selected in it; `slots`: what goes after each block
// (the comments made on it), by the block's order.
export function MdView({ text, repo, onSelect, slots }: { text: string; repo: string; onSelect?: (s: MdSelection) => void; slots?: Map<number, ReactNode> }) {
  const markdown = useMarkdown();
  const box = useRef<HTMLDivElement>(null);
  const html = markdown.html(text, repo);
  const [holders, setHolders] = useState<Map<number, HTMLElement>>(new Map());
  useEffect(() => {
    if (box.current) void drawDiagrams(box.current);
  }, [html]);
  // A holder after each block with something to show: the text is the
  // page's HTML, not React's, so what goes there is a portal.
  const wanted = [...(slots?.keys() ?? [])].sort().join(',');
  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    const blocks = [...root.querySelectorAll(BLOCKS)];
    const next = new Map<number, HTMLElement>();
    for (const old of root.querySelectorAll('.md-slot')) old.remove();
    for (const i of slots?.keys() ?? []) {
      const block = blocks[i];
      if (!block) continue;
      const holder = document.createElement('div');
      holder.className = 'md-slot';
      if (block.tagName === 'LI') block.append(holder);
      else block.after(holder);
      next.set(i, holder);
    }
    setHolders(next);
    // `wanted` stands for `slots`: its blocks, not the Map drawn anew each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, wanted]);

  const selected = () => {
    const root = box.current;
    const sel = window.getSelection();
    const quote = sel?.toString().trim();
    if (!root || !onSelect || !sel || !quote || !sel.rangeCount || !root.contains(sel.anchorNode)) return;
    const el = (sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement)?.closest(BLOCKS);
    if (!el || !root.contains(el) || el.closest('.md-slot')) return;
    onSelect({ block: [...root.querySelectorAll(BLOCKS)].indexOf(el), el, quote: quote.slice(0, 300), rect: sel.getRangeAt(0).getBoundingClientRect() });
  };

  return (
    <>
      <div ref={box} className="md md-file" onMouseUp={selected} onKeyUp={(e) => e.shiftKey && selected()} dangerouslySetInnerHTML={{ __html: html }} />
      {[...holders].map(([i, holder]) => (slots?.get(i) ? createPortal(slots.get(i), holder, `slot-${i}`) : null))}
    </>
  );
}

// A file of a PR, read whole at its head. A selection gets the draft's
// menu on a spec's PR while its conversation goes on (`notes: 'spec'`),
// whose comments go to it, and on any PR the person can comment on
// (`notes: 'pr'`, #796), whose comments go on the line of the diff the
// selection is found on (`patch`), or on the whole file.
export function PrMdView({ item, path, repo, notes, patch }: { item: string; path: string; repo: string; notes?: 'spec' | 'pr'; patch?: string }) {
  const q = useQuery({
    queryKey: ['item-file-content', item, path],
    queryFn: async () => (await ok(client.api.items[':id'].files.content.$get({ param: itemParam(item), query: { path } }))) as { sha: string; text: string },
  });
  const comments = useDraftComments(item);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  if (q.error) return <p className="nodiff">No se pudo leer el archivo: {q.error.message}</p>;
  if (!q.data) return <p className="nodiff">Leyendo…</p>;
  if (!notes) return <MdView text={q.data.text} repo={repo} />;

  const text = q.data.text;
  const here = comments.filter((c) => c.file === path && c.at.mode === 'view');
  const select = (s: MdSelection) => {
    const card = s.el.closest('.fcard')?.getBoundingClientRect();
    if (!card) return;
    const found = notes === 'pr' ? lineOfQuote(text, s.quote) : null;
    const line = found !== null && diffLines(patch).has(found) ? found : undefined;
    setMenu({
      x: s.rect.left + s.rect.width / 2 - card.left,
      y: s.rect.top - card.top - 8,
      quote: s.quote,
      start: (kind) =>
        startComment(item, {
          file: path,
          at: { mode: 'view', block: s.block, ...(line !== undefined ? { line } : {}) },
          where: notes === 'pr' ? (line !== undefined ? `línea ${line}` : 'el archivo') : whereInView(s.el),
          quote: s.quote,
          kind,
        }),
    });
  };
  const slots = new Map(
    here.map((c) => {
      const block = (c.at as { block: number }).block;
      const cards = here.filter((x) => (x.at as { block: number }).block === block).map((x) => <CommentCard key={x.id} item={item} c={x} />);

      return [block, <>{cards}</>] as const;
    }),
  );

  return (
    <>
      <MdView text={text} repo={repo} onSelect={select} slots={slots} />
      {menu && <CommentMenu at={menu} close={() => setMenu(null)} />}
    </>
  );
}
