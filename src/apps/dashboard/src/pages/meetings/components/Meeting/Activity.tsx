import type { ReactNode } from 'react';
import { hhmm, when } from '@apps/dashboard/src/lib/format.js';
import { ICON } from '@apps/dashboard/src/lib/icons.js';
import { RunCard } from '@apps/dashboard/src/lib/runs.js';
import { plural, type Detail } from '@apps/dashboard/src/pages/meetings/model.js';

export function Activity({ d, onRun }: { d: Detail; onRun: (runId: string) => void }) {
  const item = (key: string, cls: string, icon: keyof typeof ICON, title: ReactNode, at: string, extra: ReactNode = null) => ({
    at,
    el: (
      <li key={key} className={`pd-ev ${cls}`}>
        <span className="ic">{ICON[icon]}</span>
        <div className="h">
          <b>{title}</b>
          <span className="tm" title={when(at)}>
            {hhmm(at)}
          </span>
        </div>
        {extra}
      </li>
    ),
  });
  const counted = (e: { projects: number; issues: number; comments: number }) =>
    [
      e.projects ? plural(e.projects, 'proyecto', 'proyectos') : '',
      e.issues ? plural(e.issues, 'issue', 'issues') : '',
      e.comments ? plural(e.comments, 'comentario', 'comentarios') : '',
    ]
      .filter(Boolean)
      .join(', ') || 'nada';
  const events = d.events
    .map((e, i) => {
      const k = `e${i}`;
      switch (e.kind) {
        case 'uploaded':
          return item(k, 'person', 'person', `${e.by} subió las notas`, e.at);
        case 'retried':
          return item(k, 'person', 'person', `${e.by} pidió leerla de nuevo`, e.at);
        case 'worker':
          return item(k, 'small', 'wait', e.by === 'tick' ? 'El tick la vio sin worker y lanzó otro' : 'Lanzó el worker que la lee', e.at);
        case 'read':
          return item(k, 'ok', 'ok', `Propuso ${counted(e)}`, e.at, <div className="m">{plural(e.discarded, 'descartado', 'descartados')}</div>);
        case 'failed':
          return item(k, 'crit', 'crit', 'La lectura falló', e.at, <div className="bx err">{e.error}</div>);
        case 'mail':
          return item(k, e.ok ? 'small' : 'crit', 'mail', e.ok ? 'Correo al equipo del repositorio' : 'No salió el correo al equipo', e.at);
        case 'approved':
          return item(
            k,
            e.failed ? 'warn' : 'ok',
            e.failed ? 'crit' : 'ok',
            `${e.by} aprobó: ${plural(e.created, 'creado', 'creados')}${e.failed ? `, ${plural(e.failed, 'no se pudo crear', 'no se pudieron crear')}` : ''}`,
            e.at,
          );
        case 'discarded':
          return item(
            k,
            'small',
            'person',
            `${e.by} descartó ${d.status === 'discarded' && Object.values(d.results).some((r) => r.ok) ? 'el resto' : 'la reunión'}`,
            e.at,
          );
        default:
          return null;
      }
    })
    .filter((x) => x !== null);
  const runs = d.runs.map((run) => item(run.runId, 'run', 'run', 'Se leyeron las notas', run.startedAt, <RunCard run={run} onOpen={onRun} />));
  return <ol className="pd-tl">{[...events, ...runs].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((x) => x.el)}</ol>;
}
