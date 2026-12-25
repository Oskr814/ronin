import { memo, useState } from 'react';
import { CommentCard, CommentMenu, type MenuAt } from '../DraftComments.js';
import { diffLines, startComment, useDraftComments, type CommentKind } from '@apps/dashboard/src/lib/draft-comments.js';
import { addChatRef } from '@apps/dashboard/src/lib/chat/refs.js';
import { canDo, wholeUrl } from '@apps/dashboard/src/shell/state.js';
import { BIG_DIFF_LINES, fileAnchor, threadsSeen, type PrFile } from '../diff.js';
import { isMarkdown, MdToggle, PrMdView, useMdMode } from '../MdView.js';
import { diffRows, DiffTable } from '../DiffTable.js';
import type { CardCalls, Composing, FilesCtx } from '../types.js';
import { estimatedHeight, HEADER_PX, sized, useNear } from '../useNear.js';
import { Composer } from './Composer.js';
import { FileThread } from './FileThread.js';
import { AskedThread } from './AskedThread.js';
import { ChangeThread } from './ChangeThread.js';
import { MidName } from './MidName.js';
import { askedLines } from '../ronin.js';
import { filesCaps } from '../model.js';
import { unresolved } from '../findings/model.js';
import { oneOr } from '@apps/dashboard/src/pages/item/model.js';

const TALK = (
  <svg width="13" height="13" viewBox="0 0 11 11" aria-hidden="true">
    <path d="M1 1.5h9v6H4.5L2 9.8V7.5H1z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
  </svg>
);

// GitHub's own for «View file»: Octicons' eye.
const EYE = (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d="M8 2c1.981 0 3.671.992 4.933 2.078 1.27 1.091 2.187 2.345 2.637 3.023a1.62 1.62 0 0 1 0 1.798c-.45.678-1.367 1.932-2.637 3.023C11.67 13.008 9.981 14 8 14c-1.981 0-3.671-.992-4.933-2.078C1.797 10.83.88 9.576.43 8.898a1.62 1.62 0 0 1 0-1.798c.45-.677 1.367-1.931 2.637-3.022C4.33 2.992 6.019 2 8 2ZM1.679 7.932a.12.12 0 0 0 0 .136c.411.622 1.241 1.75 2.366 2.717C5.176 11.758 6.527 12.5 8 12.5c1.473 0 2.825-.742 3.955-1.715 1.124-.967 1.954-2.096 2.366-2.717a.12.12 0 0 0 0-.136c-.412-.621-1.242-1.75-2.366-2.717C10.824 4.242 9.473 3.5 8 3.5c-1.473 0-2.825.742-3.955 1.715-1.124.967-1.954 2.096-2.366 2.717ZM8 10a2 2 0 1 1-.001-3.999A2 2 0 0 1 8 10Z" />
  </svg>
);

// `eager`: its diff is drawn now, without waiting to be near the view: the
// file gone to (j/k, the tree, a comment), the one being commented.
interface CardProps {
  ctx: FilesCtx;
  file: PrFile;
  folded: boolean;
  seen: boolean;
  explicit: boolean;
  eager: boolean;
  // What was read of the whole file, for "show more lines": the map is the tab's, and changes in place.
  content: string;
  // What of the chat is on it (#1080): its lines and comments are marked.
  chat: string;
  // Its findings still to resolve (#1149): folded, it says so.
  pending: number;
  calls: CardCalls;
}

// A card is drawn again only when something of its own changed (#504): with
// hundreds of files, every "viewed", comment or reading of the PR drew all
// of them.
export const FileCard = memo(FileCardView, (prev, next) => {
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
    prev.chat === next.chat &&
    prev.pending === next.pending &&
    p.findings?.get(path) === n.findings?.get(path) &&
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
    p.changes === n.changes &&
    p.roninAsked === n.roninAsked &&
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

function FileCardView({ ctx, file, folded, seen, explicit, eager, pending, calls }: CardProps) {
  const toggle = () => calls.toggle(file);
  const setViewed = (on: boolean) => calls.setViewed(file.path, on);
  const [card, near] = useNear(eager || folded);
  // A link: Ctrl or Cmd and a click opens it in another tab of the browser.
  const wholeHref = wholeUrl(ctx.item.id, { path: file.path, sha: ctx.data.headSha });
  const openWhole = (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

    e.preventDefault();
    calls.openWhole(file.path);
  };
  const parts = file.path.split('/');
  const name = parts.pop();
  const own = threadsSeen(ctx.data.threads, ctx.review, file.path);
  const c = ctx.comp;
  // A Markdown file: its diff, rendered when asked for its «Vista» (#772).
  const removed = file.status === 'removed';
  const markdown = isMarkdown(file.path) && !removed;
  const [mode, setMode] = useMdMode(`${ctx.item.id}|${file.path}`);
  // What's selected in Código gets the draft's menu (#796): on a line of the new side its diff shows.
  const notes = useDraftComments(ctx.item.id);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const chatable = !ctx.readOnly && canDo(ctx.item.repo, 'acciones');
  const onCode = (e: React.MouseEvent<HTMLElement>) => {
    if (!ctx.notesOn && !chatable) return;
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
      ...(ctx.notesOn
        ? {
            start: (kind: CommentKind) =>
              startComment(ctx.item.id, {
                file: file.path,
                at: { mode: 'code', line, ...(from < line ? { from } : {}) },
                where: from < line ? `líneas ${from}–${line}` : `línea ${line}`,
                quote: quote.slice(0, kind === 'ask' ? 2000 : 300),
                kind,
              }),
          }
        : {}),
      ...(chatable ? { chat: () => addChatRef(ctx.item.id, { kind: 'code', path: file.path, from, to: line, sha: ctx.data.headSha }) } : {}),
    });
  };
  // What was asked of the companion (#898): under its last line while the
  // diff shows it, else on top of the file.
  // A thread is its first question; what's asked after goes in it.
  const asked = (ctx.asked ?? []).filter((q) => q.path === file.path && !q.parentId);
  const replies = (id: string) => (ctx.asked ?? []).filter((q) => q.parentId === id);
  const shownLines = markdown && mode === 'view' ? new Set<number>() : diffLines(file.patch);
  const askedAt = (line: number) => asked.filter((q) => q.to === line && shownLines.has(line));
  const askedTop = asked.filter((q) => q.to === null || !shownLines.has(q.to));
  const thread = (q: (typeof asked)[number]) => (
    <AskedThread key={`q${q.id}`} item={ctx.item.id} q={q} replies={replies(q.id)} repo={ctx.item.repo} headSha={ctx.data.headSha} />
  );
  // A change asked on lines (#960): a thread there too. One made from a question's thread goes in it.
  const changed = (ctx.changes ?? []).filter((c) => c.path === file.path && !c.questionId);
  const changedAt = (line: number) => changed.filter((c) => c.to === line && shownLines.has(line));
  const changedTop = changed.filter((c) => c.to === null || !shownLines.has(c.to));
  const changeThread = (c: (typeof changed)[number]) => <ChangeThread key={`c${c.id}`} item={ctx.item.id} repo={ctx.item.repo} c={c} />;
  const cctx: FilesCtx =
    ctx.notesOn || asked.length || changed.length
      ? {
          ...ctx,
          marked: askedLines(ctx.roninAsked ?? [], file.path),
          notes: (path, line) => {
            const here = notes.filter((n) => n.file === path && n.at.mode === 'code' && n.at.line === line);
            const cards = [
              ...here.map((n) => <CommentCard key={n.id} item={ctx.item.id} c={n} />),
              ...askedAt(line).map(thread),
              ...changedAt(line).map(changeThread),
            ];
            return cards.length ? cards : null;
          },
        }
      : ctx;
  const header = (
    <header>
      <button className="fold" aria-expanded={!folded} aria-label={folded ? 'Abrir' : 'Plegar'} onClick={toggle}>
        <span className="chev">▸</span>
      </button>
      <span className="p" title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}>
        {file.previousPath && <span className="pd">{file.previousPath} → </span>}
        {parts.length > 0 && (
          <span className="pd">
            <bdi>{parts.join('/')}/</bdi>
          </span>
        )}
        <b>
          <MidName name={name!} className="fn" />
        </b>
      </span>
      {markdown && !folded && <MdToggle mode={mode} set={setMode} />}
      {removed && <span className="fgone">Eliminado</span>}
      {removed ? (
        file.deletions > 0 && (
          <span className="addel">
            <span className="d">−{file.deletions}</span>
          </span>
        )
      ) : (
        <span className="addel">
          <span className="a">+{file.additions}</span> <span className="d">−{file.deletions}</span>
        </span>
      )}
      {!removed && !ctx.readOnly && (
        <a className="btn-s fcfile ico to-whole" title="Ver el archivo entero" aria-label="Ver el archivo entero" href={wholeHref} onClick={openWhole}>
          {EYE}
        </a>
      )}
      <button
        type="button"
        className="btn-s fcfile ico"
        title="Comentar el archivo"
        aria-label="Comentar el archivo"
        onClick={() => ctx.openComposer({ path: file.path, subject: 'file' })}
      >
        {TALK}
      </button>
      {filesCaps(ctx.item.repo).viewed && (
        <label className={`fviewed${seen ? ' on' : ''}`} title={seen ? 'Visto · desmarcar (V)' : 'Marcar como visto (V)'}>
          <input type="checkbox" checked={seen} onChange={(e) => setViewed(e.target.checked)} /> Visto
        </label>
      )}
    </header>
  );
  const comp = c && c.path === file.path && c.subject === 'file' ? <Composer ctx={ctx} file={file} /> : null;
  if (folded) {
    const big = !seen && file.additions + file.deletions > BIG_DIFF_LINES && !explicit;
    return (
      <section className={`fcard folded${removed ? ' gone' : ''}`} id={fileAnchor(file.path)} data-file={file.path} style={sized(HEADER_PX)}>
        {header}
        {comp && <div className="ftop-threads">{comp}</div>}
        {pending > 0 ? (
          <button className="fbig" onClick={toggle}>
            {unresolved(pending)} en este archivo: abrirlo
          </button>
        ) : removed ? (
          file.patch ? (
            <button className="fbig" onClick={toggle}>
              Se eliminó con {oneOr(file.deletions, 'su línea', `sus ${file.deletions} líneas`)}: mostrar el contenido
            </button>
          ) : (
            <p className="nodiff">Se eliminó este archivo binario.</p>
          )
        ) : (
          big && (
            <button className="fbig" onClick={toggle}>
              Diff grande ({file.additions + file.deletions} líneas): abrirlo
            </button>
          )
        )}
      </section>
    );
  }
  // Far from the view: as tall as its lines, without them (#504).
  if (!near)
    return (
      <section
        className={`fcard${removed ? ' gone' : ''}`}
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
  const above = top.length > 0 || comp || askedTop.length > 0 || changedTop.length > 0;
  return (
    <section
      className={`fcard${removed ? ' gone' : ''}`}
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
          {changedTop.map(changeThread)}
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
          <DiffTable ctx={cctx} file={file} rows={body.rows} Composer={Composer} />
        </div>
      ) : (
        <p className="nodiff">
          {removed ? (
            'Se eliminó este archivo binario.'
          ) : (
            <>
              GitHub no muestra el diff de este archivo
              {file.status === 'renamed' && !file.additions && !file.deletions ? ': solo se renombró' : ' (binario o demasiado grande)'}.
            </>
          )}
        </p>
      )}
      {!removed && !ctx.readOnly && (
        <a className="fbig whole-m" href={wholeHref} onClick={openWhole}>
          Ver el archivo entero
        </a>
      )}
      {menu && <CommentMenu at={menu} close={() => setMenu(null)} />}
    </section>
  );
}
