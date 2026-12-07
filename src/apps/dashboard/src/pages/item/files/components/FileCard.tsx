import { memo, useState } from 'react';
import { CommentCard, CommentMenu, type MenuAt } from '../DraftComments.js';
import { diffLines, startComment, useDraftComments } from '@apps/dashboard/src/lib/draft-comments.js';
import { BIG_DIFF_LINES, fileAnchor, threadsSeen, type PrFile } from '../diff.js';
import { isMarkdown, MdToggle, PrMdView, useMdMode } from '../MdView.js';
import { diffRows, DiffTable } from '../Diff.js';
import type { CardCalls, CardTour, Composing, FilesCtx } from '../types.js';
import { estimatedHeight, HEADER_PX, sized, useNear } from '../useNear.js';
import { Composer } from './Composer.js';
import { FileThread } from './FileThread.js';
import { AskedThread } from './AskedThread.js';

// `eager`: its diff is drawn now, without waiting to be near the view: the
// file gone to (j/k, the tree, a comment), the stop of the walk, the one
// being commented.
interface CardProps {
  ctx: FilesCtx;
  file: PrFile;
  folded: boolean;
  seen: boolean;
  explicit: boolean;
  tour?: CardTour;
  eager: boolean;
  // What was read of the whole file, for "show more lines": the map is the tab's, and changes in place.
  content: string;
  calls: CardCalls;
}

// A card is drawn again only when something of its own changed (#504): with
// hundreds of files, every "viewed", comment or reading of the PR drew all
// of them. Presenting, every one is, as the walk lights and dims them.
export const FileCard = memo(FileCardView, (prev, next) => {
  if (prev.tour || next.tour) return false;
  const p = prev.ctx;
  const n = next.ctx;
  const path = next.file.path;
  return (
    prev.file === next.file &&
    prev.folded === next.folded &&
    prev.seen === next.seen &&
    prev.explicit === next.explicit &&
    prev.eager === next.eager &&
    prev.content === next.content &&
    p.item === n.item &&
    p.data.threads === n.data.threads &&
    p.data.headSha === n.data.headSha &&
    p.review === n.review &&
    p.ronin === n.ronin &&
    p.split === n.split &&
    Boolean(p.askRonin) === Boolean(n.askRonin) &&
    p.specSession === n.specSession &&
    p.notesOn === n.notesOn &&
    p.asked === n.asked &&
    p.exp[path] === n.exp[path] &&
    [...p.busy].join() === [...n.busy].join() &&
    sameComposer(p.comp, n.comp, path)
  );
});

// Whether what's being written changed for this file: every one carries
// its file, a reply or an edit its thread's; one without, for all of them.
function sameComposer(a: Composing | null, b: Composing | null, path: string): boolean {
  if (a === b) return true;
  const here = (c: Composing | null) => Boolean(c && (!c.path || c.path === path));
  return !here(a) && !here(b);
}

function FileCardView({ ctx, file, folded, seen, explicit, tour, eager, calls }: CardProps) {
  const toggle = () => calls.toggle(file);
  const setViewed = (on: boolean) => calls.setViewed(file.path, on);
  const [card, near] = useNear(eager || folded);
  const parts = file.path.split('/');
  const name = parts.pop();
  const own = threadsSeen(ctx.data.threads, ctx.review, file.path);
  const c = ctx.comp;
  // A Markdown file, rendered unless asked for its code (#772).
  const markdown = isMarkdown(file.path) && file.status !== 'removed';
  const [mode, setMode] = useMdMode(`${ctx.item.id}|${file.path}`);
  // What's selected in Código gets the draft's menu (#796): on a line of the new side its diff shows.
  const notes = useDraftComments(ctx.item.id);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const onCode = (e: React.MouseEvent<HTMLElement>) => {
    if (!ctx.notesOn) return;
    const sel = window.getSelection();
    const quote = sel?.toString().trim();
    if (!sel || !quote || !sel.rangeCount) return;
    const rowOf = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('tr[data-k]');
    const first = rowOf(sel.anchorNode);
    const last = rowOf(sel.focusNode);
    const card = e.currentTarget.closest('.fcard')?.getBoundingClientRect();
    if (!first || !last || !card || !e.currentTarget.contains(first)) return;
    const lines = [first, last]
      .map((r) => r.dataset.k ?? '')
      .filter((k) => k.startsWith('n'))
      .map((k) => Number(k.slice(1)));
    if (!lines.length) return;
    const line = Math.max(...lines);
    const from = Math.min(...lines);
    if (!diffLines(file.patch).has(line)) return;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    setMenu({
      x: rect.left + rect.width / 2 - card.left,
      y: rect.top - card.top - 8,
      quote: quote.slice(0, 300),
      start: (kind) =>
        startComment(ctx.item.id, {
          file: file.path,
          at: { mode: 'code', line, ...(from < line ? { from } : {}) },
          where: from < line ? `líneas ${from}–${line}` : `línea ${line}`,
          quote: quote.slice(0, kind === 'ask' ? 2000 : 300),
          kind,
        }),
    });
  };
  // What was asked of the companion (#898): under its last line while the
  // diff shows it, else on top of the file.
  const asked = (ctx.asked ?? []).filter((q) => q.path === file.path);
  const shownLines = markdown && mode === 'view' ? new Set<number>() : diffLines(file.patch);
  const askedAt = (line: number) => asked.filter((q) => q.to === line && shownLines.has(line));
  const askedTop = asked.filter((q) => q.to === null || !shownLines.has(q.to));
  const thread = (q: (typeof asked)[number]) => <AskedThread key={`q${q.id}`} q={q} repo={ctx.item.repo} headSha={ctx.data.headSha} />;
  const cctx: FilesCtx =
    ctx.notesOn || asked.length
      ? {
          ...ctx,
          notes: (path, line) => {
            const here = notes.filter((n) => n.file === path && n.at.mode === 'code' && n.at.line === line);
            const cards = [...here.map((n) => <CommentCard key={n.id} item={ctx.item.id} c={n} />), ...askedAt(line).map(thread)];
            return cards.length ? cards : null;
          },
        }
      : ctx;
  const header = (
    <header>
      <button className="fold" aria-expanded={!folded} aria-label={folded ? 'Abrir' : 'Plegar'} onClick={toggle}>
        <span className="chev">▸</span>
      </button>
      <span className="p" title={file.path}>
        {file.previousPath && <span>{file.previousPath} → </span>}
        <span>{parts.length ? `${parts.join('/')}/` : ''}</span>
        <b>{name}</b>
      </span>
      {tour && tour.uncovered.size > 0 && (
        <span className="tour-miss" title="Líneas de código cambiadas que ninguna parte explica">
          {tour.uncovered.size} sin explicar
        </span>
      )}
      {markdown && !folded && <MdToggle mode={mode} set={setMode} />}
      <span className="addel">
        <span className="a">+{file.additions}</span> <span className="d">−{file.deletions}</span>
      </span>
      <button className="btn-s fcfile" title="Comentar el archivo entero" onClick={() => ctx.openComposer({ path: file.path, subject: 'file' })}>
        Comentar archivo
      </button>
      <label className={`fviewed${seen ? ' on' : ''}`}>
        <input type="checkbox" checked={seen} onChange={(e) => setViewed(e.target.checked)} /> Visto
      </label>
    </header>
  );
  const comp = c && c.path === file.path && c.subject === 'file' ? <Composer ctx={ctx} file={file} /> : null;
  if (folded) {
    const big = !seen && file.additions + file.deletions > BIG_DIFF_LINES && !explicit;
    return (
      <section className={`fcard folded${tour && !tour.here ? ' off' : ''}`} id={fileAnchor(file.path)} data-file={file.path} style={sized(HEADER_PX)}>
        {header}
        {comp && <div className="ftop-threads">{comp}</div>}
        {big && (
          <button className="fbig" onClick={toggle}>
            Diff grande ({file.additions + file.deletions} líneas): abrirlo
          </button>
        )}
      </section>
    );
  }
  // Far from the view: as tall as its lines, without them (#504).
  if (!near)
    return (
      <section
        className={`fcard${tour && !tour.here ? ' off' : ''}`}
        id={fileAnchor(file.path)}
        data-file={file.path}
        ref={card}
        style={sized(HEADER_PX + estimatedHeight(file))}
      >
        {header}
        <div className="fpend" style={{ height: estimatedHeight(file) }} aria-hidden="true" />
      </section>
    );
  const body = file.patch ? diffRows(cctx, file, own) : null;
  // On top: what's about the whole file, and what's on lines no longer in the diff.
  const top = own.filter((t) => !body?.placed.has(t));
  const above = top.length > 0 || comp || askedTop.length > 0;
  return (
    <section
      className={`fcard${tour && !tour.here ? ' off' : ''}`}
      id={fileAnchor(file.path)}
      data-file={file.path}
      ref={card}
      style={sized(HEADER_PX + estimatedHeight(file))}
    >
      {header}
      {above && (
        <div className="ftop-threads">
          {top.map((t) => (
            <FileThread key={t.url} ctx={ctx} t={t} Composer={Composer} />
          ))}
          {askedTop.map(thread)}
          {comp}
        </div>
      )}
      {markdown && mode === 'view' ? (
        <PrMdView
          item={ctx.item.id}
          path={file.path}
          repo={ctx.item.repo}
          {...(ctx.specSession ? { notes: 'spec' as const } : ctx.notesOn ? { notes: 'pr' as const, ...(file.patch ? { patch: file.patch } : {}) } : {})}
        />
      ) : body ? (
        <div onMouseUp={onCode}>
          <DiffTable ctx={cctx} file={file} rows={body.rows} Composer={Composer} tour={tour} />
        </div>
      ) : (
        <p className="nodiff">
          GitHub no muestra el diff de este archivo
          {file.status === 'renamed' && !file.additions && !file.deletions ? ': solo se renombró' : ' (binario o demasiado grande)'}.
        </p>
      )}
      {menu && <CommentMenu at={menu} close={() => setMenu(null)} />}
    </section>
  );
}
