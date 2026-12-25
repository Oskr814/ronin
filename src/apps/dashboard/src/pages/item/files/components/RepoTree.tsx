import { useMemo, type ReactNode } from 'react';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { FILE_STATUS, type PrFile } from '../diff.js';
import { foldersOf, useRepoPaths, type Folder } from '../repo-files.js';
import { MidName } from './MidName.js';

// How many a search shows: past this, it's better to keep typing.
const MAX_FOUND = 200;

interface Props {
  item: string;
  repo: string;
  sha: string;
  // The ones the pull request changes, marked as in its own list.
  changed: PrFile[];
  filter: string;
  open: string | null;
  pick(path: string): void;
}

// All the repository's files at a commit, by folder (#1146).
export function RepoTree({ item, repo, sha, changed, filter, open, pick }: Props) {
  const q = useRepoPaths(repo, sha);
  const paths = q.data?.paths;
  const root = useMemo(() => foldersOf(paths ?? []), [paths]);
  const status = useMemo(() => new Map(changed.map((f) => [f.path, f.status])), [changed]);
  const [unfolded, setUnfolded] = useViewState<Record<string, boolean>>(`files:${item}:folders`, {});

  if (q.error)
    return (
      <p className="none">
        No se pudieron leer los archivos del repositorio: {q.error.message}.{' '}
        <button type="button" className="link" onClick={() => void q.refetch()}>
          Volver a intentar
        </button>
      </p>
    );
  if (!paths) return <p className="none">Leyendo…</p>;

  const file = (path: string, depth: number, dir = '') => {
    const st = status.get(path);

    return (
      <button
        key={path}
        type="button"
        className="ffile rfile"
        style={{ paddingLeft: 8 + depth * 14 }}
        title={path}
        aria-current={path === open}
        onClick={() => pick(path)}
      >
        <span className={`fst ${st ?? ''}`} title={st && 'Cambia aquí'}>
          {st && FILE_STATUS[st]}
        </span>
        <span className="rname">
          <MidName name={path.split('/').pop()!} />
          {dir && <small>{dir}</small>}
        </span>
      </button>
    );
  };

  const wanted = filter.trim().toLowerCase();
  if (wanted) {
    const found = paths.filter((p) => p.toLowerCase().includes(wanted));
    // What's in the name goes before what's only in the folder.
    const inName = (p: string) => (p.split('/').pop()!.toLowerCase().includes(wanted) ? 0 : 1);
    found.sort((a, b) => inName(a) - inName(b) || a.localeCompare(b));
    if (!found.length) return <p className="none">Ningún archivo coincide.</p>;

    return (
      <>
        {found.slice(0, MAX_FOUND).map((p) => file(p, 0, p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''))}
        {found.length > MAX_FOUND && (
          <p className="none">
            Se muestran {MAX_FOUND} de {found.length}.
          </p>
        )}
      </>
    );
  }

  const draw = (f: Folder, depth: number): ReactNode => (
    <>
      {f.folders.map((d) => {
        const has = Boolean(open?.startsWith(`${d.path}/`));
        const on = unfolded[d.path] ?? has;

        return (
          <div key={d.path}>
            <button
              type="button"
              className="rdir"
              style={{ paddingLeft: 8 + depth * 14 }}
              aria-expanded={on}
              title={d.path}
              onClick={() => setUnfolded({ ...unfolded, [d.path]: !on })}
            >
              <span className="chev" aria-hidden="true">
                ▸
              </span>
              <span className="nm">{d.name}</span>
              {!on && changed.some((c) => c.path.startsWith(`${d.path}/`)) && <span className="rdot" title="Tiene archivos que cambian" />}
            </button>
            {on && draw(d, depth + 1)}
          </div>
        );
      })}
      {f.files.map((p) => file(p, depth))}
    </>
  );

  return (
    <>
      {draw(root, 0)}
      {q.data?.more && <p className="none">El repositorio tiene más archivos de los que se pueden listar.</p>}
    </>
  );
}
