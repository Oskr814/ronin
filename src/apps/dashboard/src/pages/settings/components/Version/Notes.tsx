import type { Release } from '@apps/dashboard/src/shell/version/query.js';

// What the versions to install bring (#1357), out of their releases: the
// text whole is in GitHub.

const SHOWN = 5;
const VERSIONS = 3;

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
const fixesOf = (pending: Release[]) => pending.reduce((sum, r) => sum + r.fixes, 0);

function ByHand({ pending }: { pending: Release[] }) {
  const steps = pending.flatMap((r) => r.byHand);
  if (!steps.length) return null;

  return (
    <p className="conn-warn">
      Antes de actualizar hay pasos a mano:{' '}
      {steps.map((step, i) => (
        <span key={step.url}>
          {i ? ', ' : ''}
          <a href={step.url} target="_blank" rel="noreferrer">
            {step.title}
          </a>
        </span>
      ))}
      .
    </p>
  );
}

export function Notes({ pending }: { pending: Release[] }) {
  const news = pending.flatMap((r) => r.news);
  const fixes = fixesOf(pending);
  const rest = [
    news.length > SHOWN ? count(news.length - SHOWN, 'novedad más', 'novedades más') : null,
    fixes ? count(fixes, 'arreglo', 'arreglos') : null,
  ].filter((text) => text !== null);

  return (
    <div className="up-notes">
      <ByHand pending={pending} />
      <ul>
        {news.slice(0, SHOWN).map((text) => (
          <li key={text}>{text}</li>
        ))}
        {rest.length ? <li>{rest.join(' y ')}</li> : null}
      </ul>
    </div>
  );
}

// Many: one line for each of the newest, and the rest counted.
export function PendingNotes({ pending }: { pending: Release[] }) {
  const rest = pending.slice(VERSIONS);
  const fixes = fixesOf(rest);

  return (
    <div className="up-notes">
      <ByHand pending={pending} />
      <p>Se pasa directo a {pending[0].version}, con todo lo de las anteriores:</p>
      <ul className="up-list">
        {pending.slice(0, VERSIONS).map((r) => (
          <li key={r.version}>
            <b>{r.version}</b>
            <span>{r.news[0] ?? count(r.fixes, 'arreglo', 'arreglos')}</span>
          </li>
        ))}
        {rest.length ? (
          <li>
            <b>{rest.length} más</b>
            <span>{fixes ? count(fixes, 'arreglo', 'arreglos') : ''}</span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
