import { Fragment } from 'react';

// An account another workspace uses too (Métricas → Suscripción): its quota
// is shared. Only the workspaces the session sees are named; the rest are
// «otro workspace».
export function Shared({ s }: { s: { names: string[]; others: number } | undefined }) {
  if (!s || s.names.length + s.others === 0) return null;

  const parts = [...s.names.map((name) => <b key={name}>{name}</b>)];
  if (s.others) parts.push(<Fragment key="otros">{s.others === 1 ? 'otro workspace' : `otros ${s.others} workspaces`}</Fragment>);
  const many = s.names.length + s.others > 1;

  return (
    <p className="mt-sub su-shared">
      Esta cuenta la {many ? 'usan' : 'usa'} también{' '}
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i === 0 ? '' : i === parts.length - 1 ? ' y ' : ', '}
          {part}
        </Fragment>
      ))}
      : la cuota es de {many ? 'todos' : 'los dos'}.
    </p>
  );
}
