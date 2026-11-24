import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useMarkdown } from '@apps/dashboard/src/shell/hooks.js';
import { itemParam } from '../model.js';

// A Markdown file in Archivos, rendered (#772): its text as the page shows
// it, Mermaid diagrams drawn, as GitHub's rich diff does. Unlike GitHub,
// rendered by default: a spec is read, not diffed. «Código» goes back to
// the diff, per file, while the page is open.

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
  const mode = useSyncExternalStore(subscribe, () => modes.get(key) ?? 'view');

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
  m.initialize({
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
      const figure = document.createElement('div');
      figure.className = 'mmd';
      figure.innerHTML = svg;
      // At its own size, readable: a wide one scrolls sideways instead of shrinking its text.
      const drawnSvg = figure.querySelector('svg');
      const width = Number(drawnSvg?.getAttribute('viewBox')?.split(/\s+/)[2]);
      if (drawnSvg && width > 0) {
        drawnSvg.style.maxWidth = 'none';
        drawnSvg.style.width = `${Math.ceil(width)}px`;
      }
      pre.replaceWith(figure);
    } catch (error) {
      pre.classList.add('mmd-bad');
      pre.title = `No se pudo dibujar el diagrama: ${(error as Error).message.split('\n')[0]}`;
    }
  }
}

export function MdView({ text, repo }: { text: string; repo: string }) {
  const markdown = useMarkdown();
  const box = useRef<HTMLDivElement>(null);
  const html = markdown.html(text, repo);
  useEffect(() => {
    if (box.current) void drawDiagrams(box.current);
  }, [html]);

  return <div ref={box} className="md md-file" dangerouslySetInnerHTML={{ __html: html }} />;
}

// A file of a PR, read whole at its head.
export function PrMdView({ item, path, repo }: { item: string; path: string; repo: string }) {
  const q = useQuery({
    queryKey: ['item-file-content', item, path],
    queryFn: async () => (await ok(client.api.items[':id'].files.content.$get({ param: itemParam(item), query: { path } }))) as { sha: string; text: string },
  });
  if (q.error) return <p className="nodiff">No se pudo leer el archivo: {q.error.message}</p>;
  if (!q.data) return <p className="nodiff">Leyendo…</p>;

  return <MdView text={q.data.text} repo={repo} />;
}
