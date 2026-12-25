import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { canDo, closeWhole, type Whole } from '@apps/dashboard/src/shell/state.js';
import { addChatRef, chatMark } from '@apps/dashboard/src/lib/chat/refs.js';
import { githubWebUrl } from '@apps/dashboard/src/lib/github-web.js';
import { CommentMenu, type MenuAt } from '../DraftComments.js';
import { hunksOf, type Line, type PrFile } from '../diff.js';
import { useRepoFile } from '../repo-files.js';
import { measureToolbar } from '../toolbarHeight.js';
import { MidName } from './MidName.js';
import { TreeButton } from './TreeButton.js';
import { WholeCode } from './WholeCode.js';

interface Props {
  item: SnapshotItem;
  whole: Whole;
  headSha: string;
  // Its change in the pull request, if it's one of its files.
  change: PrFile | undefined;
  tree: boolean;
  setTree(on: boolean): void;
  show(whole: Whole): void;
  toChange(path: string): void;
}

// A file of the repository, whole, at the pull request's head (#1146): in
// the place of the diffs, read only. Its lines go to the chat; a comment
// goes on the pull request's own lines, in its diff.
export function WholeFile({ item, whole, headSha, change, tree, setTree, show, toChange }: Props) {
  const { path, sha, line } = whole;
  const q = useRepoFile(item.repo, sha, path);
  const text = q.data?.text;
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const lines = useMemo<Line[]>(() => {
    if (text === null || text === undefined) return [];
    const all = text.split('\n');
    if (all.at(-1) === '') all.pop();

    return all.map((t, i) => ({ t: 'eq', o: i + 1, n: i + 1, text: t }));
  }, [text]);
  const added = useMemo(() => new Set((change ? hunksOf(change) : []).flatMap((h) => h.lines.filter((l) => l.t === 'add').map((l) => l.n))), [change]);
  const chatable = canDo(item.repo, 'acciones');

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      const on = e.target instanceof Element ? e.target : null;
      if (e.key !== 'Escape' || e.defaultPrevented || menu || on?.closest('input, textarea, select, [role="menu"]')) return;

      closeWhole(item.id, { back: true });
    };
    document.addEventListener('keydown', esc);

    return () => document.removeEventListener('keydown', esc);
  }, [item.id, menu]);

  // Read, it lands on the line its link says. Without one, on a phone, where
  // the page is what scrolls, opened from far down its start shows.
  const card = useRef<HTMLElement>(null);
  const landing = useRef(line);
  useLayoutEffect(() => {
    if (!card.current) return;

    const at = lines.length && landing.current ? card.current.querySelector(`tr[data-line="${landing.current}"]`) : null;
    if (at) at.scrollIntoView({ block: 'center' });
    else if (card.current.getBoundingClientRect().top < 48) card.current.scrollIntoView();
  }, [lines]);

  const onSelect = (e: React.MouseEvent<HTMLElement>) => {
    const sel = window.getSelection();
    const quote = sel?.toString().trim();
    if (!chatable || !sel?.rangeCount || !quote) return;

    const lineOf = (n: Node | null) => Number((n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('tr[data-line]')?.dataset.line);
    const ends = [lineOf(sel.anchorNode), lineOf(sel.focusNode)].filter(Boolean);
    const card = e.currentTarget.closest('.fcard')?.getBoundingClientRect();
    if (ends.length < 2 || !card) return;

    const from = Math.min(...ends);
    const to = Math.max(...ends);
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    setMenu({
      x: Math.max(110, rect.left + rect.width / 2 - card.left),
      y: rect.top - card.top - 8,
      quote: quote.slice(0, 300),
      chat: () => addChatRef(item.id, { kind: 'code', path, from, to, sha }),
    });
  };

  // A line's number puts it in the address, and takes it out.
  const at = useRef({ whole, show });
  at.current = { whole, show };
  const pick = useCallback((n: number) => {
    const { whole: now, show: go } = at.current;
    go({ path: now.path, sha: now.sha, ...(now.line === n ? {} : { line: n }) });
  }, []);

  const parts = path.split('/');
  const name = parts.pop()!;

  return (
    <>
      <div className="ftool" ref={measureToolbar}>
        <TreeButton tree={tree} setTree={setTree} />
        <div className="cmt-nav whole-nav">
          <span className="mono" title="El commit que se ve">
            {sha.slice(0, 7)}
          </span>
          {sha !== headSha && (
            <button type="button" className="link" onClick={() => show({ path, sha: headSha })}>
              Ver el último
            </button>
          )}
          <span className="cmt-end">
            <a
              className="btn-s"
              href={githubWebUrl(`${item.repo}/blob/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`)}
              target="_blank"
              rel="noopener"
            >
              En GitHub
            </a>
            <button type="button" className="btn-s" title="Volver a los cambios (Esc)" onClick={() => closeWhole(item.id, { back: true })}>
              Volver
            </button>
          </span>
        </div>
      </div>
      <div className="fcards">
        <section ref={card} className="fcard whole" data-whole={path}>
          <header>
            <span className="p" title={path}>
              {parts.length > 0 && (
                <span className="pd">
                  <bdi>{parts.join('/')}/</bdi>
                </span>
              )}
              <b>
                <MidName name={name} className="fn" />
              </b>
            </span>
            {change ? (
              <button type="button" className="link" onClick={() => toChange(path)}>
                Ver el cambio
              </button>
            ) : (
              lines.length > 0 && sha === headSha && <span className="m">Sin cambios</span>
            )}
          </header>
          {q.error ? (
            <p className="nodiff">
              No se pudo leer el archivo: {q.error.message}.{' '}
              <button type="button" className="link" onClick={() => void q.refetch()}>
                Volver a intentar
              </button>
            </p>
          ) : !q.data ? (
            <p className="nodiff">Leyendo…</p>
          ) : text === null ? (
            <p className="nodiff">{q.data.why === 'binary' ? 'Es un archivo binario' : 'Es demasiado grande para mostrarlo'}: se puede ver en GitHub.</p>
          ) : (
            <div onMouseUp={onSelect}>
              <WholeCode path={path} lines={lines} added={added} line={line} item={item.id} chat={chatMark(item.id, path)} pick={pick} />
            </div>
          )}
          {menu && <CommentMenu at={menu} close={() => setMenu(null)} />}
        </section>
      </div>
    </>
  );
}
