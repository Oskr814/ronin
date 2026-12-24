import { useState, type RefObject } from 'react';
import type { Action } from '@apps/dashboard/src/pages/item/model.js';
import { repoShort } from '@apps/dashboard/src/shell/state.js';

type Pr = NonNullable<Action['prs']>[number];

// The open pull requests that Vincular un pull request offers (#945): found
// by number, title, branch or link, and picked from the list, as the options
// of Nuevo issue. With a single one left, it's the one picked.
export function PrPick({
  prs,
  repo,
  words,
  value,
  onPick,
  inputRef,
}: {
  prs: Pr[];
  repo: string;
  words: { one: string; many: string };
  value: number | null;
  onPick: (pr: number | null) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const [query, setQuery] = useState('');
  const shown = matching(prs, query);

  const search = (text: string) => {
    setQuery(text);
    const next = matching(prs, text);
    if (next.length === 1) onPick(next[0].number);
    else if (!next.some((p) => p.number === value)) onPick(null);
  };

  return (
    <>
      <label className="field">
        <span>{words.one[0].toUpperCase() + words.one.slice(1)}</span>
        <input
          id="dlg-pr-q"
          ref={inputRef}
          autoComplete="off"
          spellCheck={false}
          placeholder="Número, título o enlace"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <fieldset className="ni-after" id="dlg-prs">
        <legend>Abiertos en {repoShort(repo)}</legend>
        {shown.length ? (
          shown.map((p) => (
            <label key={p.number} className="check">
              <input type="radio" name="dlg-pr" value={p.number} checked={value === p.number} onChange={() => onPick(p.number)} />
              <span>
                #{p.number} {p.title}
                <small>
                  {p.branch} · {p.author}
                  {p.draft ? ' · borrador' : ''}
                </small>
              </span>
            </label>
          ))
        ) : (
          <p className="m">{prs.length ? `Ningún ${words.one} abierto coincide.` : `No hay ${words.many} abiertos que no sean de otro issue.`}</p>
        )}
      </fieldset>
    </>
  );
}

// A number (12, #12, …/pull/12) finds it by its number; anything else, in its title or its branch.
export function matching(prs: Pr[], query: string): Pr[] {
  const raw = query.trim().toLowerCase();
  if (!raw) return prs;

  const number = /^(?:.*\/(?:pull|merge_requests)\/|#)?(\d+)\/?$/.exec(raw)?.[1];
  if (number) return prs.filter((p) => String(p.number).startsWith(number));

  return prs.filter((p) => `${p.title} ${p.branch}`.toLowerCase().includes(raw));
}
