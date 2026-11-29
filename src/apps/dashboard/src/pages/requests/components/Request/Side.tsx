import { useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { hhmm, when } from '@apps/dashboard/src/lib/format.js';
import { money, typeName } from '@apps/dashboard/src/lib/runs.js';
import { issueUrl, prUrl, REPRODUCTIONS, type Detail } from '@apps/dashboard/src/pages/requests/model.js';

// The request's facts beside its tabs: who asked, its app, its issue and
// PR, its runs with their cost, and the mails it sent.
export function Side({ d }: { d: Detail }) {
  const shell = useShell();
  const w = useWords()(d.repo);
  const mails = d.activity.entries.flatMap((e) => (e.type === 'event' && e.event.kind === 'mail' ? [{ at: e.at, event: e.event }] : []));
  const gh = (number: number, url: string, label: string) => (
    <>
      <a href={url} target="_blank" rel="noopener">
        {label}
      </a>{' '}
      <button className="link" onClick={() => shell.openItem(`${d.repo}#${number}`)}>
        en el tablero
      </button>
    </>
  );
  return (
    <div className="pd-side">
      <div className="pd-card">
        <h3>Pedido</h3>
        <dl className="kv">
          <dt>Quién</dt>
          <dd>
            {d.person}
            {d.email && <small>{d.email}</small>}
          </dd>
          <dt>Aplicación</dt>
          <dd>
            {d.appName} <small>{d.repo}</small>
          </dd>
          <dt>Abierto</dt>
          <dd>{when(d.createdAt)}</dd>
          <dt>Preguntas</dt>
          <dd>{d.questions} de 3</dd>
          {d.bug ? (
            <>
              <dt>Reproducciones</dt>
              <dd>
                {d.bug.reproductions.length} de {REPRODUCTIONS}
              </dd>
            </>
          ) : (
            <>
              <dt>Propuestas</dt>
              <dd>
                {d.prototypes.length + d.proposals} de 3
                {d.proposals > 0 && <small>{d.proposals === 1 ? '1 sin prototipo' : `${d.proposals} sin prototipo`}</small>}
              </dd>
            </>
          )}
          {d.issue && (
            <>
              <dt>Issue</dt>
              <dd>{gh(d.issue.number, issueUrl(d.repo, d.issue.number) ?? '#', `#${d.issue.number}`)}</dd>
            </>
          )}
          {d.work && (
            <>
              <dt>Issue</dt>
              <dd>
                <a href={d.work.url} target="_blank" rel="noopener">
                  {d.work.key}
                </a>
                {d.workItem && (
                  <>
                    {' '}
                    <button className="link" onClick={() => shell.openItem(d.workItem!)}>
                      en el tablero
                    </button>
                  </>
                )}
              </dd>
            </>
          )}
          {d.pr && (
            <>
              <dt>{capital(w.change.one)}</dt>
              <dd>{gh(d.pr, prUrl(d.repo, d.pr) ?? '#', w.change.ref(d.pr))}</dd>
            </>
          )}
        </dl>
      </div>
      <div className="pd-card">
        <h3>Corridas</h3>
        {d.runs.length ? (
          <div className="pd-costs">
            {d.runs
              .slice()
              .reverse()
              .map((run) => (
                <div key={run.runId}>
                  <span>{typeName(run.taskType)}</span>
                  <span>{run.costUsd !== undefined ? money(run.costUsd) : run.state === 'running' ? 'en curso' : '—'}</span>
                </div>
              ))}
            <div className="tot">
              <span>
                {d.runs.length} {d.runs.length === 1 ? 'corrida' : 'corridas'}
              </span>
              <span>{money(d.costUsd)}</span>
            </div>
          </div>
        ) : (
          <p className="m">Ninguna en los últimos 14 días.</p>
        )}
      </div>
      {mails.length > 0 && (
        <div className="pd-card">
          <h3>Correos</h3>
          <div className="pd-mails">
            {mails.map((e, i) => (
              <div key={i} className={e.event.ok ? '' : 'bad'}>
                <span className="tm">{hhmm(e.at)}</span>
                <span>
                  {e.event.muted ? 'apagado · ' : e.event.ok ? '' : 'no salió · '}a {e.event.to === 'team' ? 'el equipo' : d.person}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
