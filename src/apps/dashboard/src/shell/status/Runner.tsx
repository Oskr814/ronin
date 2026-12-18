import { Fragment, type ReactNode } from 'react';
import { LinearIcon } from '@apps/dashboard/src/lib/github.js';
import { dayMonth, endDay } from '@apps/dashboard/src/lib/format.js';
import { duration } from '@apps/dashboard/src/lib/runs.js';
import { short } from '@ui/time.js';
import { cycleName } from '../sidebar/Scope.js';
import { linearRepos, repoColor, repoShort, S } from '../state.js';
import { slowTickText } from './slow-tick.js';

// The runner and what it reads of GitHub and Linear, in the status bar's
// dropdown.

const lines = (parts: ReactNode[]) => parts.flatMap((part, i) => (i ? [<br key={`b${i}`} />, part] : [part]));
const ago = (at: string) => `hace ${short(Date.now() - Date.parse(at))}`;

export function Runner() {
  return (
    <>
      <Tick />
      {linearRepos().map((linear) => (
        <LinearRead key={linear.repo} linear={linear} />
      ))}
      <GithubRead />
    </>
  );
}

function Tick() {
  const { runner, repos } = S.snap!;
  const { tick, slots } = runner;
  const used = (slots.repos ?? []).map((r) => `${repoShort(r.repo)}: ${r.used} de ${r.limit}`);

  return (
    <section>
      <h3>Runner</h3>
      <dl className="kv">
        <dt>Agentes</dt>
        <dd>{used.length ? lines(used) : `${slots.used} de ${slots.limit} lugares ocupados`}</dd>
        <dt>Último tick</dt>
        <dd>{tick.lastTickAt ? `${ago(tick.lastTickAt)}, duró ${duration(tick.lastTickDurationMs ?? 0)}` : 'sin datos hoy'}</dd>
        {tick.slow.length ? (
          <>
            <dt>Tick lento</dt>
            <dd>{lines(tick.slow.map(slowTickText))}</dd>
          </>
        ) : null}
        <dt>Último evento</dt>
        <dd>{tick.lastEventAt ? ago(tick.lastEventAt) : 'sin datos hoy'}</dd>
        <dt>Repositorios</dt>
        <dd>
          {lines(
            repos.map((repo) => (
              <span key={repo} className="repo-tag">
                <i style={{ background: repoColor(repo) }} />
                {repo}
              </span>
            )),
          )}
        </dd>
      </dl>
    </section>
  );
}

function LinearRead({ linear }: { linear: ReturnType<typeof linearRepos>[number] }) {
  const { cycle } = linear;

  return (
    <section>
      <h3>
        <LinearIcon /> Linear · {repoShort(linear.repo)}
      </h3>
      <dl className="kv">
        {linear.workspace ? (
          <>
            <dt>Workspace</dt>
            <dd>
              {linear.workspace}
              {cycle ? ` (equipo ${cycle.team})` : ''}
            </dd>
          </>
        ) : null}
        <dt>Ciclo actual</dt>
        <dd>{cycle ? `${cycleName(cycle)}, ${dayMonth(cycle.startsAt)} – ${endDay(cycle.endsAt)}` : 'ninguno'}</dd>
        <dt>Leído</dt>
        <dd>{linear.error ? <span className="bad">no se pudo leer: {linear.error}</span> : linear.fetchedAt ? ago(linear.fetchedAt) : 'sin leer'}</dd>
      </dl>
    </section>
  );
}

function GithubRead() {
  return (
    <section>
      <h3>GitHub</h3>
      <dl className="kv">
        {S.snap!.github.map((g) => (
          <Fragment key={g.repo}>
            <dt>{repoShort(g.repo)}</dt>
            <dd>
              {g.error ? (
                <>
                  <span className="bad">no se pudo leer: {g.error}</span>
                  {g.fetchedAt ? `, datos de ${ago(g.fetchedAt)}` : ''}
                </>
              ) : g.fetchedAt ? (
                `leído ${ago(g.fetchedAt)}`
              ) : (
                'sin leer'
              )}
            </dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}
