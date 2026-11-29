import { LinearIcon } from '@apps/dashboard/src/lib/github.js';
import { cycleName } from '../sidebar/Scope.js';
import { currentCycleOf, detailOf, type Item } from '../state.js';
import { endDay, safeLinear } from './model.js';

// Without the synced issue, only the reference ronin left on GitHub.
export function LinearCtx({ item }: { item: Item }) {
  const l = item.linear;
  const ref = (detailOf(item.id) as { linear?: { id: string; url?: string } } | undefined)?.linear;
  if (!l)
    return ref ? (
      <section>
        <h3>
          <LinearIcon /> Linear
        </h3>
        <dl className="kv">
          <dt>Issue</dt>
          <dd>
            {safeLinear(ref.url) ? (
              <a href={ref.url} target="_blank" rel="noopener">
                {ref.id} ↗
              </a>
            ) : (
              ref.id
            )}
          </dd>
        </dl>
      </section>
    ) : null;
  const current = l.cycle?.current ? currentCycleOf(item.repo) : null;
  return (
    <section>
      <h3>
        <LinearIcon /> Linear
      </h3>
      <dl className="kv">
        <dt>Issue</dt>
        <dd>
          {safeLinear(l.url) ? (
            <a href={l.url} target="_blank" rel="noopener">
              {l.id} ↗
            </a>
          ) : (
            l.id
          )}
        </dd>
        <dt>Estado</dt>
        <dd>{l.state.name}</dd>
        <dt>Proyecto</dt>
        <dd>{l.project ? l.project.name : '—'}</dd>
        <dt>Ciclo</dt>
        <dd>{l.cycle ? `${cycleName(l.cycle)}${current ? `, termina el ${endDay(current.endsAt)}` : ''}` : '—'}</dd>
        {l.assignee ? (
          <>
            <dt>Asignado</dt>
            <dd>{l.assignee}</dd>
          </>
        ) : null}
      </dl>
      {l.cycle?.current && item.kind === 'issue' ? (
        <p className="note">Es del ciclo actual: si no alcanzan los lugares para agentes, ronin lo toma antes que los demás.</p>
      ) : null}
    </section>
  );
}
