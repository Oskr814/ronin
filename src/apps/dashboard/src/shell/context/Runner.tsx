import { Fragment, type ReactNode } from 'react';
import { LinearIcon } from '@apps/dashboard/src/lib/github.js';
import { dayMonth } from '@apps/dashboard/src/lib/format.js';
import { duration } from '@apps/dashboard/src/lib/runs.js';
import { short } from '@ui/time.js';
import { useWords } from '../hooks.js';
import { cycleName } from '../sidebar/Scope.js';
import { linearRepos, repoColor, repoShort, S } from '../state.js';
import { slowTickText } from '../StatusBar.js';
import { endDay } from './model.js';

// What this session sees and why (#106): everything as an admin, or the
// repos GitHub says it can at least triage.
const PERMISSION: Record<string, string> = { triage: 'triage', push: 'escritura', maintain: 'maintain', admin: 'administrador' };
function Access() {
  const access = S.snap!.access;
  if (!access) return null;
  if (access.admin)
    return (
      <section>
        <h3>Tu acceso</h3>
        <p className="note" style={{ margin: 0 }}>
          Eres administrador del tablero: ves todos los repositorios.
        </p>
      </section>
    );
  return (
    <section>
      <h3>Tu acceso</h3>
      <dl className="kv">
        {access.repos.map((r) => (
          <Fragment key={r.repo}>
            <dt>
              <span className="repo-tag">
                <i style={{ background: repoColor(r.repo) }} />
                {repoShort(r.repo)}
              </span>
            </dt>
            <dd>{PERMISSION[r.permission] ?? r.permission} en GitHub</dd>
          </Fragment>
        ))}
      </dl>
      <p className="note">
        Ves los repositorios en los que puedes gestionar issues (triage o más) en GitHub. Se vuelve a consultar cada 10 minutos: si te dan o te sacan acceso, el
        tablero lo sigue.
      </p>
    </section>
  );
}

const lines = (parts: ReactNode[]) => parts.flatMap((part, i) => (i ? [<br key={`b${i}`} />, part] : [part]));

export function Runner() {
  const words = useWords();
  const snap = S.snap!;
  const { tick, slots } = snap.runner;
  const repos = (slots.repos ?? []).map((r) => `${repoShort(r.repo)}: ${r.used} de ${r.limit}`);
  return (
    <>
      <Access />
      <section>
        <h3>Runner</h3>
        <dl className="kv">
          <dt>Agentes</dt>
          <dd>{repos.length ? lines(repos) : `${slots.used} de ${slots.limit} lugares ocupados`}</dd>
          <dt>Último tick</dt>
          <dd>
            {tick.lastTickAt ? `hace ${short(Date.now() - Date.parse(tick.lastTickAt))}, duró ${duration(tick.lastTickDurationMs ?? 0)}` : 'sin datos hoy'}
          </dd>
          {tick.slow.length ? (
            <>
              <dt>Tick lento</dt>
              <dd>{lines(tick.slow.map(slowTickText))}</dd>
            </>
          ) : null}
          <dt>Último evento</dt>
          <dd>{tick.lastEventAt ? `hace ${short(Date.now() - Date.parse(tick.lastEventAt))}` : 'sin datos hoy'}</dd>
          <dt>Repositorios</dt>
          <dd>
            {lines(
              snap.repos.map((repo) => (
                <span key={repo} className="repo-tag">
                  <i style={{ background: repoColor(repo) }} />
                  {repo}
                </span>
              )),
            )}
          </dd>
        </dl>
      </section>
      <section>
        <h3>Previews arriba</h3>
        {snap.previews.length ? (
          snap.previews.map((p, i) => (
            <div key={i} className="pv-row">
              <div>
                {p.appName} con {words(p.repo).change.ref(p.prNumber)}{' '}
                <span className="m">
                  {repoShort(p.repo)}
                  {p.updating ? ', actualizando' : p.preparing ? ', preparando datos' : ''}
                </span>
              </div>
              {/^https?:\/\//.test(p.url) ? (
                p.preparing ? (
                  <span className="url off">{p.url.replace(/^https?:\/\//, '')}</span>
                ) : (
                  <a className="url" href={p.url} target="_blank" rel="noopener">
                    {p.url.replace(/^https?:\/\//, '')}
                  </a>
                )
              ) : null}
            </div>
          ))
        ) : (
          <p className="note">Ninguna.</p>
        )}
      </section>
      {linearRepos().map((l) => (
        <section key={l.repo}>
          <h3>
            <LinearIcon /> Linear · {repoShort(l.repo)}
          </h3>
          <dl className="kv">
            {l.workspace ? (
              <>
                <dt>Workspace</dt>
                <dd>
                  {l.workspace}
                  {l.cycle ? ` (equipo ${l.cycle.team})` : ''}
                </dd>
              </>
            ) : null}
            <dt>Ciclo actual</dt>
            <dd>{l.cycle ? `${cycleName(l.cycle)}, ${dayMonth(l.cycle.startsAt)} – ${endDay(l.cycle.endsAt)}` : 'ninguno'}</dd>
            <dt>Leído</dt>
            <dd>
              {l.error ? (
                <span className="bad">no se pudo leer: {l.error}</span>
              ) : l.fetchedAt ? (
                `hace ${short(Date.now() - Date.parse(l.fetchedAt))}`
              ) : (
                'sin leer'
              )}
            </dd>
          </dl>
        </section>
      ))}
      <section>
        <h3>GitHub</h3>
        <dl className="kv">
          {snap.github.map((g) => (
            <Fragment key={g.repo}>
              <dt>{repoShort(g.repo)}</dt>
              <dd>
                {g.error ? (
                  <>
                    <span className="bad">no se pudo leer: {g.error}</span>
                    {g.fetchedAt ? `, datos de hace ${short(Date.now() - Date.parse(g.fetchedAt))}` : ''}
                  </>
                ) : g.fetchedAt ? (
                  `leído hace ${short(Date.now() - Date.parse(g.fetchedAt))}`
                ) : (
                  'sin leer'
                )}
              </dd>
            </Fragment>
          ))}
        </dl>
      </section>
    </>
  );
}
