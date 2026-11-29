import { when } from '@apps/dashboard/src/lib/format.js';
import { money, typeName } from '@apps/dashboard/src/lib/runs.js';
import { chars, source, type Detail } from '@apps/dashboard/src/pages/meetings/model.js';

export function Side({ d }: { d: Detail }) {
  return (
    <div className="pd-side">
      <div className="pd-card">
        <h3>Reunión</h3>
        <dl className="kv">
          {d.at && (
            <>
              <dt>Cuándo</dt>
              <dd>{when(d.at)}</dd>
            </>
          )}
          <dt>Repositorio</dt>
          <dd>{d.repo}</dd>
          <dt>Subida</dt>
          <dd>
            {d.by}
            <small>{when(d.createdAt)}</small>
          </dd>
          <dt>Notas</dt>
          <dd>
            {source(d)}
            <small>{chars(d.chars)}</small>
          </dd>
          {d.link && /^https?:\/\//.test(d.link) && (
            <>
              <dt>Link</dt>
              <dd>
                <a href={d.link} target="_blank" rel="noopener noreferrer">{`${d.link.replace(/^https?:\/\//, '').slice(0, 40)} ↗`}</a>
              </dd>
            </>
          )}
        </dl>
      </div>
      {d.runs.length > 0 && (
        <div className="pd-card">
          <h3>Corridas</h3>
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
          </div>
        </div>
      )}
    </div>
  );
}
