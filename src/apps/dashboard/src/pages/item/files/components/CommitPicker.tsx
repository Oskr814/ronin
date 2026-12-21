import { useEffect, useRef, useState } from 'react';
import { ago } from '@ui/time.js';
import { Chevron } from '@ui/components/Chevron.js';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { chooseCommit, FILTER_FROM, matches, placeOf, rangeCommits, UNSENT, useChosenCommit, useCommits } from '../commits.js';
import { useSinceRange } from '../heads.js';

// Above Archivos (#946): what it shows, the whole PR, what came since the
// person's last visit (#955), one of its commits, or the changes asked of
// ronin not sent yet, one or together. Without more than one commit to
// choose from, nothing.
// The commits go as a line, as git draws them: the unsent ones on top, with
// a dashed rail, where the PR ends, and the PR's under it. The ways of
// seeing several together go first, off the line: they aren't commits.

function Item({ on, title, k, small, pick, row }: { on: boolean; title: string; k: string; small: string; pick: () => void; row?: boolean }) {
  return (
    <button type="button" role="menuitemradio" className={row ? 'row' : undefined} aria-checked={on} onClick={pick}>
      <b>{title}</b>
      <span className="k">{k}</span>
      <small>{small}</small>
    </button>
  );
}

export function CommitPicker({ item, repo }: { item: string; repo: string }) {
  const w = useWords()(repo);
  const { data } = useCommits(item, true);
  const ref = useChosenCommit(item, data);
  const sinceRef = useSinceRange(item);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const box = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;

    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;

      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc, true);

    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);

  if (!data || data.commits.length + data.unsent.length < 2) return null;

  const { commits, unsent } = data;
  const since = sinceRef ? rangeCommits(data, sinceRef) : null;
  const chosenSince = ref ? rangeCommits(data, ref) : null;
  const place = ref && !chosenSince ? placeOf(data, ref) : null;
  const label = !ref
    ? 'Todos los commits'
    : chosenSince
      ? `Desde tu última visita · ${chosenSince.length}`
      : ref === UNSENT
        ? `Sin enviar · ${unsent.length}`
        : place!.unsent
          ? `Sin enviar · ${place!.at + 1} de ${unsent.length}`
          : `Commit ${place!.at + 1} de ${commits.length}`;
  const pick = (to: string | null) => {
    chooseCommit(item, to);
    setOpen(false);
    const diffs = document.getElementById('fdiffs');
    if (diffs) diffs.scrollTop = 0;
  };
  const filter = commits.length > FILTER_FROM;
  const unsentShown = [...unsent].reverse().filter((c) => matches(q, c.subject, c.sha, c.by));
  const pushedShown = [...commits].reverse().filter((c) => matches(q, c.subject, c.sha, c.author));
  const files = (n: number) => `${n} ${n === 1 ? 'archivo' : 'archivos'}`;
  const head = commits.at(-1);

  return (
    <span className="cmt-pick" ref={box}>
      <button
        type="button"
        className="btn-s"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setQ('');
          setOpen(!open);
        }}
      >
        {label}
        <Chevron open={open} />
      </button>
      {open && (
        <div className="menu tl" role="menu" aria-label="Qué commits">
          {filter && (
            <div className="cmt-qbox">
              <input
                type="search"
                className="cmt-q"
                placeholder="Filtrar commits"
                aria-label="Filtrar commits"
                value={q}
                autoFocus
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
          )}
          {!q && (
            <Item
              on={!ref}
              title="Todos los commits"
              k={String(commits.length)}
              small={`${capital(w.change.the)} como está en GitHub`}
              pick={() => pick(null)}
            />
          )}
          {!q && unsent.length > 1 && (
            <Item
              on={ref === UNSENT}
              title="Todos los cambios sin enviar"
              k={String(unsent.length)}
              small="En un solo diff, como quedarían al enviarlos"
              pick={() => pick(UNSENT)}
            />
          )}
          {!q && since && sinceRef && (
            <Item
              on={ref === sinceRef}
              title="Desde tu última visita"
              k={String(since.length)}
              small={since.length === 1 ? 'El commit que llegó desde entonces' : `Los ${since.length} commits que llegaron desde entonces`}
              pick={() => pick(sinceRef)}
            />
          )}
          {unsentShown.length > 0 && (
            <div className="tlg unsent">
              <h4>
                <span className="ahead">↑{unsent.length}</span> Sin enviar, en el taller y la preview
              </h4>
              {unsentShown.map((c) => (
                <Item
                  key={c.sha}
                  row
                  on={ref === c.sha}
                  title={c.subject}
                  k={c.sha.slice(0, 7)}
                  small={`pedido por ${c.by} · ${ago(c.at)} · ${files(c.files)}`}
                  pick={() => pick(c.sha)}
                />
              ))}
            </div>
          )}
          {unsentShown.length > 0 && pushedShown.length > 0 && head && (
            <div className="tl-edge">
              {capital(w.change.the)} llega hasta <span className="mono">{head.sha.slice(0, 7)}</span>
            </div>
          )}
          {pushedShown.length > 0 && (
            <div className="tlg">
              <h4>
                En {w.change.the}
                {filter ? ', el más nuevo primero' : ''}
              </h4>
              {pushedShown.map((c) => (
                <Item
                  key={c.sha}
                  row
                  on={ref === c.sha}
                  title={c.subject}
                  k={c.sha.slice(0, 7)}
                  small={[c.author, c.date && ago(c.date)].filter(Boolean).join(' · ')}
                  pick={() => pick(c.sha)}
                />
              ))}
              {data.more && !q && <p className="m cmt-more">GitHub muestra solo los primeros {commits.length} commits.</p>}
            </div>
          )}
          {q && !unsentShown.length && !pushedShown.length && <p className="none m cmt-more">Ningún commit coincide.</p>}
        </div>
      )}
    </span>
  );
}
