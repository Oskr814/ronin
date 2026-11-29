import type { Metrics } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { DAY_MS } from '@apps/dashboard/src/lib/format.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { capital, type Words } from '@apps/dashboard/src/lib/words.js';
import { ago, useNow } from '@ui/time.js';
import { duration, num } from '@apps/dashboard/src/pages/metrics/format.js';
import { MiniBars } from '../MiniBars.js';

type Person = Metrics['people'][number];
type SortKey = keyof Person & string;

const cols = (words: Words): Array<[SortKey, string, string?]> => [
  ['login', 'Persona'],
  ['open', 'Asignados abiertos'],
  ['resolved', 'Resueltos'],
  ['resolutionMedian', 'Mediana resolución', 'hide-m'],
  ['merged', capital(`${words.change.many} mergeados`), 'hide-m'],
  ['reviewRounds', 'Rondas de review', 'hide-m'],
  ['reviews', 'Reviews hechas', 'hide-m'],
  ['reviewWaitMedian', 'Tarda en revisar', 'hide-m'],
  ['waitingOnThem', 'Esperan su review'],
];

export function People({ m, words }: { m: Metrics; words: Words }) {
  const shell = useShell();
  const COLS = cols(words);
  const now = useNow();
  const [sort, setSort] = useViewState<SortKey>('mt.sort', 'resolved');
  const [dir, setDir] = useViewState('mt.dir', -1);
  const [open, setOpen] = useViewState<string | null>('mt.open', null);
  const value = (p: Person) => (p[sort] as number | null) ?? -1;
  const people = [...m.people].sort((x, y) => (sort === 'login' ? dir * x.login.localeCompare(y.login) : dir * (value(x) - value(y))));
  const maxDone = Math.max(...people.map((p) => p.resolved), 1);
  const toggle = (login: string) => setOpen(open === login ? null : login);
  return (
    <div className="mt-scroll">
      <table className="mt-ppl">
        <thead>
          <tr>
            {COLS.map(([k, label, cls]) => (
              <th key={k} className={cls ?? ''} aria-sort={sort === k ? (dir < 0 ? 'descending' : 'ascending') : undefined}>
                <button
                  onClick={() => {
                    setDir(sort === k ? -dir : k === 'login' ? 1 : -1);
                    setSort(k);
                  }}
                >
                  {label}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {people.flatMap((p) => {
            const av = p.agent ? (
              <span className="seal mt-av">浪人</span>
            ) : /^[\w-]+$/.test(p.login) ? (
              <img className="mt-av" src={`https://avatars.githubusercontent.com/${p.login}?s=44`} alt="" />
            ) : (
              <span className="mt-av" />
            );
            const isOpen = open === p.login;
            const row = (
              <tr
                key={p.login}
                className="mt-p"
                aria-expanded={isOpen}
                tabIndex={0}
                onClick={(e) => {
                  if (!(e.target as HTMLElement).closest('button, a')) toggle(p.login);
                }}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    toggle(p.login);
                  }
                }}
              >
                <td>
                  <span className="mt-who">
                    {av}
                    {p.login}
                    {p.agent ? (
                      <>
                        {' '}
                        <span className="chip plain">agente</span>
                      </>
                    ) : null}
                  </span>
                </td>
                <td>
                  {p.open}
                  {p.quiet ? (
                    <>
                      {' '}
                      <span className="mt-warn" title="sin movimiento hace más de 14 días">
                        · {p.quiet} {p.quiet === 1 ? 'quieto' : 'quietos'}
                      </span>
                    </>
                  ) : null}
                </td>
                <td>
                  <span className="mt-cell">
                    <i style={{ width: `${Math.round((p.resolved / maxDone) * 46)}px` }} />
                    {p.resolved}
                  </span>
                </td>
                <td className="hide-m">{duration(p.resolutionMedian)}</td>
                <td className="hide-m">{p.merged}</td>
                <td className="hide-m">{num(p.reviewRounds)}</td>
                <td className="hide-m">{p.reviews ?? '—'}</td>
                <td className="hide-m">{p.agent ? '—' : duration(p.reviewWaitMedian)}</td>
                <td className={(p.waitingOnThem ?? 0) > 2 ? 'mt-warn' : undefined}>{p.waitingOnThem ?? '—'}</td>
              </tr>
            );
            if (!isOpen) return [row];
            return [
              row,
              <tr key={`${p.login}-det`} className="mt-det">
                <td colSpan={COLS.length}>
                  <div className="mt-det-g">
                    <div>
                      <h4>Resueltos por {m.days === 7 ? 'día' : 'semana'}</h4>
                      <MiniBars values={p.perBucket} color={p.agent ? 'var(--hanko)' : 'var(--run)'} />
                    </div>
                    <div>
                      <h4>Abiertos, el más quieto primero</h4>
                      <ul className="mt-list">
                        {p.openList.length ? (
                          p.openList.map((i) => (
                            <li key={`${i.repo}#${i.number}`}>
                              <button
                                className="link"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  shell.openItem(`${i.repo}#${i.number}`);
                                }}
                              >
                                #{i.number}
                              </button>
                              <span className="t">{i.title}</span>
                              <span className={`a${now - Date.parse(i.updatedAt) > 14 * DAY_MS ? ' mt-warn' : ''}`}>
                                {i.blocked ? 'bloqueado · ' : ''}movido {ago(i.updatedAt, now)}
                              </span>
                            </li>
                          ))
                        ) : (
                          <li className="m">Nada abierto.</li>
                        )}
                      </ul>
                    </div>
                  </div>
                </td>
              </tr>,
            ];
          })}
          {people.length ? null : (
            <tr>
              <td colSpan={COLS.length} className="m">
                Nadie tuvo actividad en este período.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
