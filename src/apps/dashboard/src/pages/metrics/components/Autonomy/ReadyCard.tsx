import type { ReactNode } from 'react';
import type { AutonomyMetrics as Data } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { LEVEL_NAME, SCOPE_NAME } from '@apps/dashboard/src/lib/autonomy.js';
import { CaseLink } from './CaseLink.js';

// Métricas → Autonomía (#739): how far a scope of an app is from being
// ready for less review, with the cases that fail it.

const READY_CASES = 15;
const READY_SHARE = 0.9;

type Readiness = Data['byRepo'][number]['readiness'][number];
type Miss = Readiness['misses'][number];

const pct = (n: number, of: number) => (of ? Math.round((100 * n) / of) : 0);

// One of the conditions to be ready: how far it is, against what it needs.
function Check({ label, desc, met, value, bar, goal }: { label: string; desc: string; met: boolean; value: ReactNode; bar: number; goal: number }) {
  return (
    <div className={`mt-check${met ? ' met' : ''}`}>
      <div className="mt-check-h">
        <span className="mt-check-i" aria-hidden="true">
          {met ? '✓' : '○'}
        </span>
        <b>{label}</b>
        <span className="mt-check-v">{value}</span>
      </div>
      <div className="mt-check-b" role="presentation">
        <i style={{ width: `${Math.min(100, bar)}%` }} />
        <s style={{ left: `${goal}%` }} />
      </div>
      <div className="mt-check-d">{desc}</div>
    </div>
  );
}

export function ReadyCard({ repo, x, titles, workspace }: { repo: string; x: Readiness; titles: Record<string, string>; workspace: string | null }) {
  const shell = useShell();
  const enough = x.cases >= READY_CASES;
  const cleanOk = x.cases > 0 && x.clean >= READY_SHARE * x.cases;
  const shadow = x.level === 'shadow';
  const shadowOk = x.shadowCases >= READY_CASES && x.shadowAgreed >= READY_SHARE * x.shadowCases;
  const titleOf = (m: Miss) => (m.request ? titles[String(m.request)] : undefined);

  return (
    <section className="pd-card mt-card mt-ready" data-ready={`${x.app} ${x.scope}`}>
      <h3>
        {x.app} · {SCOPE_NAME[x.scope]} <span className="m">{x.scope}</span>
        <span className="int-chip">{LEVEL_NAME[x.level] ?? x.level}</span>
        {x.ready ? <span className="int-chip ok">Listo para subir</span> : null}
      </h3>
      <Check
        label="Casos"
        desc={`Cambios de este alcance ya mergeados. Hacen falta ${READY_CASES} para juzgar.`}
        met={enough}
        value={`${x.cases} de ${READY_CASES}`}
        bar={pct(x.cases, READY_CASES)}
        goal={100}
      />
      <Check
        label="Salieron como se propuso"
        desc="El diff no salió más grande que lo estimado ni tocó archivos que la propuesta técnica no nombraba. Hace falta 90 %."
        met={cleanOk}
        value={x.cases ? `${x.clean} de ${x.cases} · ${pct(x.clean, x.cases)} %` : '—'}
        bar={pct(x.clean, x.cases)}
        goal={90}
      />
      {shadow ? (
        <Check
          label="El dev decidió lo que el agente habría hecho"
          desc={`En sombra, el agente anota si lo habría hecho solo y lo compara con lo que decidió el dev. Hacen falta ${READY_CASES} decisiones y 90 %.${
            x.shadowPending ? ` ${x.shadowPending === 1 ? 'Uno espera' : `${x.shadowPending} esperan`} la decisión de un dev.` : ''
          }`}
          met={shadowOk}
          value={x.shadowCases ? `${x.shadowAgreed} de ${x.shadowCases} · ${pct(x.shadowAgreed, x.shadowCases)} %` : 'Sin decisiones'}
          bar={pct(x.shadowAgreed, x.shadowCases)}
          goal={90}
        />
      ) : null}
      {x.misses.length ? (
        <>
          <div className="mt-ready-sub">Los casos que no cuentan a favor</div>
          <ul className="mt-misses">
            {x.misses.map((m, i) => (
              <li key={i}>
                <CaseLink repo={repo} request={m.request} pr={m.request ? undefined : m.pr} />
                <span className="t">
                  {titleOf(m) ?? (m.pr ? `${repo.split('/')[1]}#${m.pr}` : '')}
                  {m.request && m.pr ? (
                    <>
                      {' '}
                      <CaseLink repo={repo} pr={m.pr} />
                    </>
                  ) : null}
                </span>
                <span className="mt-miss-why">{m.why}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {workspace ? (
        <div className="mt-ready-go">
          <a
            href={`/ajustes/workspaces/${workspace}/autonomia`}
            onClick={(event) => {
              event.preventDefault();
              shell.openSettings('workspaces', `${workspace}/autonomia`);
            }}
          >
            Cambiar el nivel en Ajustes ›
          </a>
        </div>
      ) : null}
    </section>
  );
}
