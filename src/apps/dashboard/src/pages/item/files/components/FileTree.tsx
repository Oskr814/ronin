import { Fragment } from 'react';
import { FILE_STATUS, type DiffThread, type pendingOf, type PrFile } from '../diff.js';

const TALK = (
  <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true">
    <path d="M1 1.5h9v6H4.5L2 9.8V7.5H1z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
  </svg>
);

interface Props {
  files: PrFile[];
  threads: DiffThread[];
  // The comments in the person's review.
  pending: ReturnType<typeof pendingOf>;
  viewed: Set<string>;
  shown: string | undefined;
  filter: string;
  setFilter(q: string): void;
  tree: boolean;
  setTree(on: boolean): void;
  go(path: string): void;
}

// The files on the left, by folder: what's said on each, what's in the
// person's review, and whether it was viewed.
export function FileTree({ files, threads, pending, viewed, shown, filter, setFilter, tree, setTree, go }: Props) {
  const open = (path: string) => threads.filter((t) => t.path === path && !t.isResolved).length;
  const pendingIn = (path: string) => pending.filter((x) => x.t.path === path).length;
  const lower = filter.toLowerCase();
  const byDir = new Map<string, PrFile[]>();
  for (const f of files.filter((x) => !lower || x.path.toLowerCase().includes(lower))) {
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir)!.push(f);
  }
  const rows = [...byDir].map(([dir, list]) => (
    <Fragment key={dir}>
      {dir && (
        <div className="fdir" title={dir}>
          <bdi>{dir}/</bdi>
        </div>
      )}
      {list.map((f) => {
        const talk = open(f.path);
        const seen = viewed.has(f.path);
        const pd = pendingIn(f.path);
        return (
          <button key={f.path} className={`ffile${seen ? ' seen' : ''}`} data-path={f.path} aria-current={f.path === shown} onClick={() => go(f.path)}>
            <span className={`fst ${f.status}`} title={f.status}>
              {FILE_STATUS[f.status] ?? '?'}
            </span>
            <span className="nm">{f.path.split('/').pop()}</span>
            {pd > 0 && (
              <span className="pd" title={`${pd} en tu revisión`}>
                ✎{pd}
              </span>
            )}
            {talk > 0 && (
              <span className="talk" title={`${talk} sin resolver`}>
                {TALK}
                {talk}
              </span>
            )}
            {seen ? (
              <span className="ck" title="Visto">
                ✓
              </span>
            ) : (
              <span className="addel">
                <span className="a">+{f.additions}</span> <span className="d">−{f.deletions}</span>
              </span>
            )}
          </button>
        );
      })}
    </Fragment>
  ));
  const seenCount = files.filter((f) => viewed.has(f.path)).length;

  return (
    <div className="ftree">
      <div className="ftop">
        <input type="search" id="fq" placeholder="Filtrar archivos" value={filter} aria-label="Filtrar archivos" onChange={(e) => setFilter(e.target.value)} />
        <button className="btn-s ftreex" onClick={() => setTree(!tree)}>
          Cerrar
        </button>
      </div>
      <div className="fseen">
        <span className="fprog-bar">
          <i style={{ width: `${(seenCount / files.length) * 100}%` }} />
        </span>
        {seenCount} de {files.length} vistos
      </div>
      <div className="frows" id="ftrows">
        {rows.length ? rows : <p className="none">Ningún archivo coincide.</p>}
      </div>
    </div>
  );
}
