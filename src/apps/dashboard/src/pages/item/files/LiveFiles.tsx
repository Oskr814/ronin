import { type ReactNode, useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSession, useWords, type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { isMobile } from '@apps/dashboard/src/lib/format.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { useLiveFiles } from '@apps/dashboard/src/lib/live.js';
import { diffRows, DiffTable, type FilesCtx } from './Diff.js';
import { isMarkdown, MdToggle, MdView, type MdSelection } from './MdView.js';
import { CommentCard, CommentMenu, CommentsBar, type MenuAt } from './DraftComments.js';
import { startComment, useDraftComments, whereInView, type DraftComment } from '@apps/dashboard/src/lib/draft-comments.js';
import { FILE_STATUS, fileAnchor, type PrFile } from './diff.js';
import type { PrFiles } from './model.js';
import { scrollToStay } from './scrollToStay.js';
import { measureToolbar } from './toolbarHeight.js';
import { TreeButton, useTree } from './components/TreeButton.js';

// Archivos while the PR's preview has a live edit session (#752): the same
// tree and diffs, with a switch between the PR's files and what the session
// changed on top of its head — not a commit yet, so there's nothing to
// comment on or mark as viewed.

type Source = 'pr' | 'live';

// Which one each item shows: the session's, until the person picks.
const chosen = new Map<string, Source>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export function useFilesSource(item: SnapshotItem): Source | null {
  const live = item.preview?.live;
  const source = useSyncExternalStore(subscribe, () => chosen.get(item.id) ?? null);
  // The chat over the preview on the companion (#898, part 6b) leaves no
  // pending files of its own: its changes are commits, in the PR's Archivos.
  if (!live || live.files === 0) return null;
  return source ?? 'live';
}

function choose(item: string, source: Source): void {
  chosen.set(item, source);
  for (const fn of listeners) fn();
}

export function SourceSwitch({ item, prCount }: { item: SnapshotItem; prCount: number | null }) {
  const source = useFilesSource(item);
  const w = useWords()(item.repo);
  const live = item.preview?.live;
  if (!live || !source) return null;
  return (
    <span className="seg lv-src" role="group" aria-label="Qué cambios">
      <button aria-pressed={source === 'pr'} onClick={() => choose(item.id, 'pr')}>
        {w.change.one[0]!.toUpperCase() + w.change.one.slice(1)}
        {prCount !== null ? ` · ${prCount}` : ''}
      </button>
      <button aria-pressed={source === 'live'} onClick={() => choose(item.id, 'live')}>
        <Dot cls="warn" />
        Sesión en vivo · {live.files}
      </button>
    </span>
  );
}

const asPrFile = (f: DraftFile): PrFile => ({
  path: f.path,
  status: f.status,
  additions: f.additions,
  deletions: f.deletions,
  ...(f.patch ? { patch: f.patch } : {}),
});

export function LiveFiles({ item, prCount }: { item: SnapshotItem; prCount: number | null }) {
  const session = useSession();
  const live = item.preview?.live;
  const w = useWords()(item.repo);
  const q = useLiveFiles(live?.id, true);
  const base = q.data?.base ?? '';

  return (
    <DraftFiles
      item={item}
      anchor="files-live"
      base={base}
      loading={q.isLoading}
      empty="La sesión no tiene cambios sin guardar."
      files={(q.data?.files ?? []).map((f) => ({
        ...f,
        tag: f.requests.length ? `${f.requests.length === 1 ? 'pedido' : 'pedidos'} ${f.requests.join(', ')}` : undefined,
        tagTitle: 'Los pedidos de la sesión que lo cambiaron',
      }))}
      tool={<SourceSwitch item={item} prCount={prCount} />}
      band={
        live && (
          <div className="lv-band">
            <Dot cls="warn" />
            <span>
              Sin guardar: lo que cambió la sesión en vivo de {live.owner}
              {session.me && live.owner.toLowerCase() === session.me.toLowerCase() ? ' (tú)' : ''}
              {base ? (
                <>
                  {' '}
                  sobre <span className="mono">{base.slice(0, 7)}</span>
                </>
              ) : null}
              . No está en {w.change.the}, así que aquí no se comenta ni se marca como visto. Se actualiza con cada pedido.
            </span>
          </div>
        )
      }
    />
  );
}

// A file of changes that aren't a commit yet: a live session's, a spec's draft (#772).
export interface DraftFile {
  path: string;
  status: 'added' | 'modified' | 'removed';
  additions: number;
  deletions: number;
  patch?: string;
  // Next to its name: the requests that changed it, «última respuesta».
  tag?: string;
  tagTitle?: string;
  // Changed by the last answer: marked.
  recent?: boolean;
  // The whole file, when it's Markdown: «Vista» renders it (#772).
  content?: string;
}

// The tree and the diffs of changes that aren't a commit yet, read only:
// nothing to comment on or mark as viewed.
export function DraftFiles({
  item,
  anchor,
  base,
  files: list,
  loading,
  empty,
  tool,
  band,
  annotate,
}: {
  item: SnapshotItem;
  anchor: string;
  base: string;
  files: DraftFile[];
  loading: boolean;
  empty: string;
  tool?: ReactNode;
  band?: ReactNode;
  // A spec's draft (#772): comments to ronin on its files, sent together to its conversation.
  annotate?: { session: string };
}) {
  const [tree, setTree] = useTree();
  const [mode, setMode] = useState<'unified' | 'split'>('unified');
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [modes, setModes] = useState<Map<string, 'view' | 'code'>>(new Map());
  const box = useRef<HTMLTextAreaElement | null>(null);
  const files = useMemo(() => list.map((f) => ({ live: f, pr: asPrFile(f) })), [list]);
  const comments = useDraftComments(item.id);
  const [menu, setMenu] = useState<(MenuAt & { file: string }) | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  // The menu over what was picked, relative to its card.
  const openMenu = (file: string, card: Element | null, rect: DOMRect, quote: string, start: MenuAt['start']) => {
    const c = card?.getBoundingClientRect();
    if (!c) return;
    setMenu({ file, x: rect.left + rect.width / 2 - c.left, y: rect.top - c.top - 8, quote, start });
  };
  const notesAt = (file: string, match: (c: DraftComment) => boolean) => {
    const here = comments.filter((c) => c.file === file && match(c));
    return here.length ? here.map((c) => <CommentCard key={c.id} item={item.id} c={c} />) : null;
  };
  const split = !isMobile() && mode === 'split';

  // What the diff's table needs of the tab: only what draws it.
  const ctx: FilesCtx = {
    item,
    readOnly: true,
    data: { pr: item.number ?? 0, author: '', headSha: base, files: [], threads: [] } as PrFiles,
    ronin: undefined,
    bot: undefined,
    review: null,
    comp: null,
    box,
    busy: new Set(),
    split,
    contents: new Map(),
    exp: {},
    setComp: () => {},
    openComposer: () => {},
    focus: () => {},
    send: async () => {},
    askRonin: null,
    resolve: async () => {},
    deletePending: async () => {},
    showMore: async () => {},
    suggest: () => {},
    ...(annotate
      ? {
          onLine: (path: string, line: number, text: string, at: HTMLElement) =>
            openMenu(path, at.closest('.fcard'), at.getBoundingClientRect(), text, (kind) =>
              startComment(item.id, { file: path, at: { mode: 'code', line }, where: `línea ${line}`, quote: text.trim(), kind }),
            ),
          notes: (path: string, line: number) => notesAt(path, (c) => c.at.mode === 'code' && c.at.line === line),
        }
      : {}),
  };
  const add = files.reduce((n, f) => n + f.live.additions, 0);
  const del = files.reduce((n, f) => n + f.live.deletions, 0);
  const byDir = new Map<string, typeof files>();
  for (const f of files) {
    const dir = f.live.path.includes('/') ? f.live.path.slice(0, f.live.path.lastIndexOf('/')) : '';
    byDir.set(dir, [...(byDir.get(dir) ?? []), f]);
  }
  const go = (path: string) => {
    const card = document.getElementById(fileAnchor(path));
    if (card) scrollToStay(card);
    // On a phone the tree covers the diffs: choosing a file closes it.
    if (isMobile()) setTree(false);
  };

  return (
    <div className={`doc files${tree ? ' with-tree' : ''}`} id="doc" data-key={`${item.id}:${anchor}`}>
      <div className="ftree">
        <div className="ftop ftreex">
          <button className="btn-s" onClick={() => setTree(false)}>
            Cerrar
          </button>
        </div>
        <div className="frows" id="ftrows">
          {[...byDir].map(([dir, list]) => (
            <div key={dir}>
              {dir && (
                <div className="fdir" title={dir}>
                  <bdi>{dir}/</bdi>
                </div>
              )}
              {list.map((f) => (
                <button
                  key={f.live.path}
                  className={`ffile${f.live.recent ? ' recent' : ''}${f.live.status === 'removed' ? ' gone' : ''}`}
                  data-path={f.live.path}
                  onClick={() => go(f.live.path)}
                >
                  <span className={`fst ${f.live.status}`} title={f.live.status}>
                    {FILE_STATUS[f.live.status] ?? '?'}
                  </span>
                  <span className="nm">{f.live.path.split('/').pop()}</span>
                  <span className="addel">
                    <span className="a">+{f.live.additions}</span> <span className="d">−{f.live.deletions}</span>
                  </span>
                </button>
              ))}
            </div>
          ))}
          {!files.length && <p className="none">{loading ? 'Leyendo…' : empty}</p>}
        </div>
      </div>
      <div className="fdiffs" id="fdiffs">
        <div className="ftool" ref={measureToolbar}>
          <TreeButton tree={tree} setTree={setTree} />
          {tool}
          <span className="seg">
            <button aria-pressed={mode === 'unified'} onClick={() => setMode('unified')}>
              Unificado
            </button>
            <button aria-pressed={mode === 'split'} onClick={() => setMode('split')}>
              Lado a lado
            </button>
          </span>
          <span>
            {files.length} {files.length === 1 ? 'archivo' : 'archivos'} ·{' '}
            <span className="addel">
              <span className="a">+{add}</span> <span className="d">−{del}</span>
            </span>
          </span>
        </div>
        {band}
        <div className="fcards">
          {files.map(({ live: f, pr }) => {
            const parts = f.path.split('/');
            const name = parts.pop();
            const fold = folded[f.path] ?? false;
            const body = pr.patch ? diffRows(ctx, pr, []) : null;
            const rendered = f.content !== undefined && isMarkdown(f.path) && (modes.get(f.path) ?? 'code') === 'view';
            return (
              <section
                key={f.path}
                className={`fcard${fold ? ' folded' : ''}${f.recent ? ' recent' : ''}${f.status === 'removed' ? ' gone' : ''}`}
                id={fileAnchor(f.path)}
                data-file={f.path}
              >
                <header>
                  <button
                    className="fold"
                    aria-expanded={!fold}
                    aria-label={fold ? 'Abrir' : 'Plegar'}
                    onClick={() => setFolded({ ...folded, [f.path]: !fold })}
                  >
                    <span className="chev">▸</span>
                  </button>
                  <span className="p" title={f.path}>
                    <span>{parts.length ? `${parts.join('/')}/` : ''}</span>
                    <b>{name}</b>
                  </span>
                  {f.status === 'removed' && <span className="fgone">Eliminado</span>}
                  {f.tag && (
                    <span className="lv-req" title={f.tagTitle}>
                      {f.tag}
                    </span>
                  )}
                  {annotate && comments.some((c) => c.file === f.path) && (
                    <span className="dc-count">
                      {comments.filter((c) => c.file === f.path).length} {comments.filter((c) => c.file === f.path).length === 1 ? 'comentario' : 'comentarios'}
                    </span>
                  )}
                  {f.content !== undefined && isMarkdown(f.path) && !fold && (
                    <MdToggle mode={modes.get(f.path) ?? 'code'} set={(mode) => setModes(new Map(modes).set(f.path, mode))} />
                  )}
                  <span className="addel">
                    <span className="a">+{f.additions}</span> <span className="d">−{f.deletions}</span>
                  </span>
                </header>
                {fold ? null : rendered ? (
                  <MdView
                    text={f.content!}
                    repo={item.repo}
                    {...(annotate
                      ? {
                          onSelect: (s: MdSelection) =>
                            openMenu(f.path, s.el.closest('.fcard'), s.rect, s.quote, (kind) =>
                              startComment(item.id, { file: f.path, at: { mode: 'view', block: s.block }, where: whereInView(s.el), quote: s.quote, kind }),
                            ),
                          slots: new Map(
                            comments
                              .filter((c) => c.file === f.path && c.at.mode === 'view')
                              .map((c) => [
                                (c.at as { block: number }).block,
                                notesAt(f.path, (x) => x.at.mode === 'view' && x.at.block === (c.at as { block: number }).block),
                              ]),
                          ),
                        }
                      : {})}
                  />
                ) : body ? (
                  <DiffTable ctx={ctx} file={pr} rows={body.rows} Composer={() => null} />
                ) : (
                  <p className="nodiff">Sin diff para mostrar (binario o demasiado grande).</p>
                )}
                {menu && menu.file === f.path && <CommentMenu at={menu} close={closeMenu} />}
              </section>
            );
          })}
        </div>
        {annotate && <CommentsBar item={item.id} session={annotate.session} />}
      </div>
    </div>
  );
}
