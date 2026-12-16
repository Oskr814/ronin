import { Dot, duration, money, runTitle } from '@apps/dashboard/src/lib/runs.js';
import { short } from '@ui/time.js';
import { useSnapshot, useWords } from '../hooks.js';
import { sliceOfPage } from '../sidebar/SliceMark.js';
import { type Item, itemRuns, S } from '../state.js';
import { GithubCtx } from './GithubCtx.js';
import { LinearCtx } from './LinearCtx.js';
import { CHECK_STATE } from './model.js';
import { SlicesCtx } from './SlicesCtx.js';
import { PausedCtx } from './PausedCtx.js';
import { Preview } from './Preview.js';
import { ItemProject } from './ProjectCtx.js';
import { QuotaWait } from './QuotaWait.js';

export function ItemCtx({ item }: { item: Item }) {
  const w = useWords()(item.repo);
  const runs = itemRuns(item);
  const shown = runs.length ? runs[Math.min(S.runIdx[item.id] ?? 0, runs.length - 1)] : null;
  const cost = runs.reduce((sum, run) => sum + (run.costUsd ?? 0), 0);
  const failed = runs.filter((run) => ['error', 'timeout', 'cut'].includes(run.state)).length;
  const parent = sliceOfPage(useSnapshot(), item.id);
  return (
    <>
      <GithubCtx item={item} />
      <LinearCtx item={item} />
      <PausedCtx item={item} />
      {item.status === 'blocked' ? (
        <section>
          <h3>Por qué está bloqueado</h3>
          <div className="why">
            {item.block ? (
              <>
                <b>Hace {short(Date.now() - Date.parse(item.block.at))}.</b> {item.block.reason}
                {item.block.excerpt ? <span className="ask">{item.block.excerpt}</span> : null}
              </>
            ) : (
              'ronin no guardó el motivo en este runner (puede ser de antes del tablero): está en el email del bloqueo.'
            )}{' '}
            <span className="ask">
              Cuando esté resuelto, <b>Destrabar</b>, arriba en la página.
            </span>
          </div>
        </section>
      ) : null}
      <QuotaWait item={item} />
      <ItemProject item={item} />
      {/* Its slices, or on a slice's page its issue's (#1002). */}
      {item.slices?.length ? <SlicesCtx item={item} /> : parent ? <SlicesCtx item={parent.issue} /> : null}
      {item.pr?.checks?.length ? (
        <section>
          <h3>Checks de {w.change.ref(item.pr.number)}</h3>
          <ul className="checks">
            {item.pr.checks.map((check, i) => (
              <li key={i}>
                <Dot cls={CHECK_STATE[check.outcome][0]} />
                <span>{check.name}</span>
                <span className="m">{CHECK_STATE[check.outcome][1]}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {item.preview && !item.preview.paused ? <Preview item={item} preview={item.preview} /> : null}
      {shown ? (
        <>
          <section>
            <h3>Esta corrida</h3>
            <dl className="kv">
              <dt>Tarea</dt>
              <dd>
                {runTitle(shown)}
                {shown.sliceIndex !== undefined ? `, slice ${shown.sliceIndex + 1}` : ''}
              </dd>
              {shown.model ? (
                <>
                  <dt>Modelo</dt>
                  <dd>
                    {shown.model}
                    {shown.effort ? `, ${shown.effort}` : ''}
                  </dd>
                </>
              ) : null}
              <dt>Cuenta</dt>
              <dd>{shown.account}</dd>
              <dt>Empezó</dt>
              <dd>{new Date(shown.startedAt).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' })}</dd>
              {shown.durationMs !== undefined ? (
                <>
                  <dt>Duró</dt>
                  <dd>{duration(shown.durationMs)}</dd>
                </>
              ) : null}
              {shown.costUsd !== undefined ? (
                <>
                  <dt>Costo</dt>
                  <dd>{money(shown.costUsd)}</dd>
                </>
              ) : null}
              <dt>Worktree</dt>
              <dd className="mono" style={{ fontSize: '12px' }}>
                {shown.worktree}
              </dd>
            </dl>
          </section>
          <section>
            <h3>Últimos 14 días</h3>
            <dl className="kv">
              <dt>Corridas</dt>
              <dd>
                {runs.length}
                {failed ? `, ${failed} con error` : ''}
              </dd>
              {cost ? (
                <>
                  <dt>Costo</dt>
                  <dd>{money(cost)}</dd>
                </>
              ) : null}
            </dl>
          </section>
        </>
      ) : null}
    </>
  );
}
