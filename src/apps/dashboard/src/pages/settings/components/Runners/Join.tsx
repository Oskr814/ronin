import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { Runner } from './query.js';

// Step 2 of adding a runner: the command for its machine, with the code
// that's shown only now, and whether it joined.
export function Join({ url, code, runner, onClose }: { url: string; code: string; runner: Runner | undefined; onClose: () => void }) {
  const shell = useShell();
  const command = `scripts/runner.sh join ${url} ${code}`;
  const joined = runner !== undefined && runner.state !== 'waiting';
  const copy = () =>
    void navigator.clipboard?.writeText(command).then(
      () => shell.toast('Comando copiado.'),
      () => shell.toast('No se pudo copiar: selecciona el comando y cópialo a mano.'),
    );

  return (
    <div className="aj-row">
      <div className="wide conn-form" data-runnerjoin>
        <span className="conn-step">Paso 2 de 2 · Conexión</span>
        <b>En la máquina, con Docker y la tailnet, desde una copia del repositorio de ronin</b>
        <div className="runner-cmd">
          <code>{command}</code>
          {navigator.clipboard ? (
            <button className="btn-s" onClick={copy}>
              Copiar
            </button>
          ) : null}
        </div>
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
