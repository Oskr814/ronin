import { Command } from '@apps/dashboard/src/lib/Command.js';
import type { Runner } from './query.js';

// Step 2 of adding a runner: the command for its machine, with the code
// that's shown only now and the central node's version, and whether it joined.
export function Join({
  url,
  code,
  version,
  runner,
  onClose,
}: {
  url: string;
  code: string;
  version: string | null;
  runner: Runner | undefined;
  onClose: () => void;
}) {
  const command = `scripts/runner.sh join ${url} ${code}${version ? ` ${version}` : ''}`;
  const joined = runner !== undefined && runner.state !== 'waiting';

  return (
    <div className="aj-row">
      <div className="wide conn-form" data-runnerjoin>
        <span className="conn-step">Paso 2 de 2 · Conexión</span>
        <b>En la máquina, con Docker y la tailnet, desde la carpeta de la instalación</b>
        <Command code={command} />
        <small>El código sirve una vez y vence en 15 minutos.</small>
        <p role="status">{joined ? <span className="ok-t">● {runner.name} se conectó</span> : <span className="conn-warn">○ Esperando a la máquina…</span>}</p>
        <div className="acts">
          <button className={joined ? 'btn-s primary' : 'btn-s'} onClick={onClose}>
            {joined ? 'Listo' : 'Cerrar'}
          </button>
        </div>
      </div>
    </div>
  );
}
