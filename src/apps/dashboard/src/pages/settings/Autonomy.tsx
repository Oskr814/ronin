import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useCommonWords, useShell, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { ago, useNow } from '@ui/time.js';
import { LEVEL_NAME, LEVELS, scopeName, type Level } from '@apps/dashboard/src/lib/autonomy.js';
import { onCommit, Row, Sec } from './parts.js';

// Ajustes → Workspaces → <workspace> → Autonomía (#739): how much review
// each scope of each app of its repos needs, and at tacit, how many hours a
// change waits for someone to stop it. The level is set here; whether
// a scope is ready to raise it is read in Métricas → Autonomía, with its
// cases.

const LEVEL_DESC: Record<Level, string> = {
  review: 'Un dev decide en la tarjeta del pedido, como siempre.',
  shadow: 'Igual que con revisión, pero el agente anota si lo habría hecho solo y lo compara con lo que decidió el dev.',
  tacit:
    'Se hace sin preguntar. Si el diff pasa los controles, espera las horas que diga su alcance (24 si no se cambian) a que alguien lo frene y después se mergea.',
  free: 'Se hace y, si el diff pasa los controles, se mergea.',
};

const load = (slug: string) => ok(client.api.settings.workspaces[':slug'].autonomy.$get({ param: { slug } }));
const key = (slug: string) => ['settings', 'autonomy', slug];

export function WorkspaceAutonomy({ slug }: { slug: string }) {
  const shell = useShell();
  const snap = useSnapshot();
  const now = useNow();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: key(slug), queryFn: () => load(slug) });
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const w = useCommonWords(query.data?.repos.map((r) => r.repo) ?? []);
  if (query.error) return <p className="bad">{(query.error as Error).message}</p>;
  if (!query.data) return <div className="empty">Cargando…</div>;

  type At = { repo: string; app: string; scope: string };
  const post = async (at: At, change: { level: Level } | { tacitHours: number }, done: string, fail: string) => {
    setSaving(`${at.repo} ${at.app} ${at.scope}`);
    setError(null);
    try {
      queryClient.setQueryData(key(slug), await ok(client.api.settings.workspaces[':slug'].autonomy.$post({ param: { slug }, json: { ...at, ...change } })));
      await queryClient.invalidateQueries({ queryKey: ['metrics-autonomy'] });
      shell.toast(done);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      setError(`${fail}: ${(e as Error).message}`);
      await queryClient.invalidateQueries({ queryKey: key(slug) });
    } finally {
      setSaving(null);
    }
  };
  const save = (at: At, level: Level) =>
    post(at, { level }, `Guardado: ${at.app}, ${scopeName(at.scope).toLowerCase()}, queda «${LEVEL_NAME[level]}».`, 'No se pudo cambiar el nivel');
  const saveHours = (at: At, hours: number) =>
    post(
      at,
      { tacitHours: hours },
      `Guardado: ${at.app}, ${scopeName(at.scope).toLowerCase()}, espera ${hours === 1 ? '1 hora' : `${hours} horas`}.`,
      'No se pudo cambiar la espera',
    );
  const limits = query.data.tacitHours;
  const metrics = (
    <a
      href="/metricas/autonomia"
      onClick={(event) => {
        event.preventDefault();
        shell.openMetrics('autonomia');
      }}
    >
      Métricas → Autonomía
    </a>
  );

  return (
    <>
      <p className="lead">
        Cuánta revisión necesita cada alcance de cada aplicación para los pedidos menores del portal y los cambios de los trabajos con propuesta técnica. Subir
        un nivel lo decide una persona; baja solo un paso en cuanto alguien pide cambios en un {w.change.one} que iba solo. Si un alcance está listo para subir
        {snap.metrics ? <>, y con qué casos, se ve en {metrics}</> : ', lo dice su fila'}.
      </p>
      <Sec title="Los niveles">
        <dl className="aj-levels">
          {LEVELS.map((l) => (
            <div key={l}>
              <dt>{LEVEL_NAME[l]}</dt>
              <dd>{LEVEL_DESC[l]}</dd>
            </div>
          ))}
          <div>
            <dt>Los techos</dt>
            <dd>
              Un cambio estructural llega como mucho a aprobación tácita, y uno del equipo nunca sale de la revisión. Si el diff se sale del alcance estimado o
              de la propuesta técnica, vuelve a la revisión de un dev.
            </dd>
          </div>
        </dl>
      </Sec>
      {error && <p className="bad">{error}</p>}
      {query.data.repos.length ? null : <div className="empty">Este workspace no tiene repositorios.</div>}
      {query.data.repos.map((r) =>
        r.apps.length ? (
          r.apps.map((a) => (
            <Sec key={`${r.repo} ${a.app}`} title={a.app} lead={r.repo}>
              {a.scopes.map((x) => {
                const at = { repo: r.repo, app: a.app, scope: x.scope };
                const allowed = LEVELS.slice(0, LEVELS.indexOf(x.ceiling as Level) + 1);
                return (
                  <Row
                    key={x.scope}
                    label={
                      <>
                        {scopeName(x.scope)} <small className="mono">{x.scope}</small>
                      </>
                    }
                    desc={
                      <>
                        {x.since ? `Desde ${ago(x.since, now)}, por ${x.by}${x.why ? `: ${x.why}` : ''}. ` : ''}
                        {x.cases ? `${x.cases} ${x.cases === 1 ? 'caso' : 'casos'}.` : 'Sin casos todavía.'}
                        {x.ready ? <span className="int-chip ok aj-ready">Listo para subir</span> : null}
                      </>
                    }
                    ctl={
                      <div className="aj-ctl-row">
                        <select
                          className="aj-in"
                          aria-label={`Nivel de ${a.app}, ${scopeName(x.scope)}`}
                          value={x.level}
                          disabled={saving !== null || allowed.length === 1}
                          onChange={(e) => void save(at, e.target.value as Level)}
                        >
                          {allowed.map((l) => (
                            <option key={l} value={l}>
                              {LEVEL_NAME[l]}
                            </option>
                          ))}
                        </select>
                        {x.level === 'tacit' ? (
                          <span className="aj-wait">
                            <span className="aj-unit pre">espera</span>
                            <input
                              key={x.tacitHours}
                              className="aj-num"
                              type="number"
                              min={limits.min}
                              max={limits.max}
                              step="1"
                              aria-label={`Horas de espera de ${a.app}, ${scopeName(x.scope)}`}
                              defaultValue={String(x.tacitHours)}
                              disabled={saving !== null}
                              ref={onCommit((el) => {
                                const hours = Number(el.value);
                                if (hours !== x.tacitHours) void saveHours(at, hours);
                              })}
                            />
                            <span className="aj-unit">{x.tacitHours === 1 ? 'hora' : 'horas'}</span>
                          </span>
                        ) : null}
                      </div>
                    }
                  />
                );
              })}
            </Sec>
          ))
        ) : (
          <Sec key={r.repo} title={r.repo}>
            <div className="m">Sin aplicaciones en su ronin.app.json, ni casos todavía.</div>
          </Sec>
        ),
      )}
    </>
  );
}
