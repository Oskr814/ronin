import { useNow } from '@ui/time.js';
import { useProgress } from '../lib/programs/progress.js';
import { isGoing, usePrograms, type Program } from '../lib/programs/query.js';
import { retryText } from '../lib/programs/text.js';
import { useShell } from './hooks.js';
import { S } from './state.js';

// Above every page while an agent that's in use lacks its program (#1381),
// as after an update: its tasks wait. The agent's page says it itself.

const Left = ({ p }: { p: Program }) => useProgress(p, true).amount;

const tasks = (n: number, one: string, many: string) => (n === 1 ? `1 tarea ${one}` : `${n} tareas ${many}`);

export function ProgramsNotice() {
  const { programs, install } = usePrograms();
  const shell = useShell();
  // Drawn again as the minutes go by.
  useNow();
  if (S.page === 'ajustes' && S.aj.sec === 'workspaces' && S.aj.workspace) return null;

  const admin = Boolean(S.snap?.access.admin);
  const again = (p: Program) => void install(p.kind).catch((error: Error) => shell.toast(error.message));

  return programs
    .filter((p) => p.used && p.step !== 'installed')
    .map((p) =>
      p.step === 'failed' ? (
        <div key={p.kind} className="int-notice" role="status">
          <span>
            <b>No se pudo actualizar {p.name}.</b> {p.why} {p.waiting ? `${tasks(p.waiting, 'espera', 'esperan')}. ` : ''}
            {retryText(p.retryAt)}
          </span>
          {admin ? (
            <button className="btn-s" onClick={() => again(p)}>
              Volver a intentar
            </button>
          ) : null}
        </div>
      ) : (
        <div key={p.kind} className="int-notice in-wait" role="status">
          <span>
            <b>Actualizando {p.name}.</b> {p.waiting ? `${tasks(p.waiting, 'empieza', 'empiezan')} al terminar.` : 'Las tareas empiezan al terminar.'}
          </span>
          {isGoing(p) ? <Left p={p} /> : null}
        </div>
      ),
    );
}
