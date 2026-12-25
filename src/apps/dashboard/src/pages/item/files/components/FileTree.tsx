import { Fragment, type ReactNode } from 'react';
import { FILE_STATUS, type DiffThread, type pendingOf, type PrFile } from '../diff.js';
import { byFolder } from '../folders.js';
import { MidName } from './MidName.js';
import type { PrChange } from '../changes.js';
import { unresolved, type FindingKind } from '../findings/model.js';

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
  // Each file's findings still to resolve (#1149), and the gravest one's kind.
  findings?: Map<string, { n: number; kind: FindingKind }>;
  // What was asked of ronin on each file (#960), and whether only those are shown.
  ronin: Map<string, number>;
  onlyRonin: boolean;
  setOnlyRonin(on: boolean): void;
  // The commits of ronin not sent yet on each file (#1028), and opening one.
  unsent?: Map<string, PrChange[]>;
  openCommit?(change: PrChange): void;
  // All the repository's files (#1146), in the place of the ones that change.
  repo?: { on: boolean; set(on: boolean): void; rows: ReactNode };
}

// The files on the left, by folder: what's said on each in GitHub, what's in
// the person's review, what was asked of ronin, and whether it was viewed.
export function FileTree({
  files,
  threads,
  pending,
  viewed,
  shown,
  filter,
  setFilter,
  tree,
  setTree,
  go,
  findings,
  ronin,
  onlyRonin,
  setOnlyRonin,
  unsent,
  openCommit,
  repo,
}: Props) {
  const open = (path: string) => threads.filter((t) => t.path === path && !t.isResolved).length;
  const pendingIn = (path: string) => pending.filter((x) => x.t.path === path).length;
  const lower = filter.toLowerCase();
  const withRonin = files.filter((f) => ronin.has(f.path)).length;
  const only = onlyRonin && withRonin > 0;
  const rows = byFolder(files.filter((x) => (!lower || x.path.toLowerCase().includes(lower)) && (!only || ronin.has(x.path)))).map(([dir, list]) => (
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
        const rn = ronin.get(f.path) ?? 0;
        const ahead = unsent?.get(f.path) ?? [];
        const fx = findings?.get(f.path);

        return (
          <button
            key={f.path}
            className={`ffile${seen ? ' seen' : ''}${f.status === 'removed' ? ' gone' : ''}`}
            data-path={f.path}
            title={f.path}
            aria-current={f.path === shown}
            onClick={() => go(f.path)}
          >
            <span className={`fst ${f.status}`} title={f.status}>
              {FILE_STATUS[f.status] ?? '?'}
            </span>
            <MidName name={f.path.split('/').pop()!} />
            <span className="fbadges">
              {ahead.length > 0 && (
                // Ahead of the PR, as git marks commits not pushed: its first one opens.
                <span
                  className="ahead"
                  role="link"
                  title={`${ahead.length === 1 ? '1 commit del agente sin enviar' : `${ahead.length} commits del agente sin enviar`}: ${ahead.map((c) => c.commitSha!.slice(0, 7)).join(', ')}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    openCommit?.(ahead[0]!);
                  }}
                >
                  ↑{ahead.length}
                </span>
              )}
              {fx && (
                <span className={`fxc fxk-${fx.kind}`} title={unresolved(fx.n)}>
                  {fx.n}
                </span>
              )}
              {rn > 0 && (
                <span className="rnk" title={`${rn} con ronin: preguntas y pedidos`}>
                  <img src="/favicon.svg" alt="" />
                  {rn}
                </span>
              )}
              {pd > 0 && (
                <span className="pd" title={`${pd} en tu revisión`}>
                  ✎{pd}
                </span>
              )}
              {talk > 0 && (
                <span className="talk" title={`${talk} sin resolver en GitHub`}>
                  {TALK}
                  {talk}
                </span>
              )}
            </span>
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

  return (
    <div className="ftree">
      <div className="ftop">
        <input
          type="search"
          id="fq"
          placeholder={repo?.on ? 'Buscar en el repositorio' : 'Filtrar archivos'}
          value={filter}
          aria-label="Filtrar archivos"
          onChange={(e) => setFilter(e.target.value)}
        />
        <button className="btn-s ftreex" onClick={() => setTree(!tree)}>
          Cerrar
        </button>
      </div>
      {repo && (
        <div className="tfilt" role="group" aria-label="De dónde">
          <button type="button" aria-pressed={!repo.on} onClick={() => repo.set(false)}>
            Cambian · {files.length}
          </button>
          <button type="button" aria-pressed={repo.on} onClick={() => repo.set(true)}>
            Repositorio
          </button>
        </div>
      )}
      {withRonin > 0 && !repo?.on && (
        <div className="tfilt" role="group" aria-label="Qué archivos">
          <button type="button" aria-pressed={!only} onClick={() => setOnlyRonin(false)}>
            Todos
          </button>
          <button type="button" aria-pressed={only} onClick={() => setOnlyRonin(true)}>
            Con el agente · {withRonin}
          </button>
        </div>
      )}
      <div className="frows" id="ftrows">
        {repo?.on ? repo.rows : rows.length ? rows : <p className="none">Ningún archivo coincide.</p>}
      </div>
    </div>
  );
}
