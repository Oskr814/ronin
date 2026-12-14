import { capital, type Words } from '@apps/dashboard/src/lib/words.js';
import type { Repo } from '@apps/dashboard/src/pages/settings/model.js';
import { onCommit, Row, Sec, Switch } from '@apps/dashboard/src/pages/settings/parts.js';

// Its releases from the dashboard.
export function Deploys({ repo, r, w, save }: { repo: string; r: Repo; w: Words; save: (body: Record<string, unknown>) => Promise<void> }) {
  const deploy = (key: 'on' | 'prerelease' | 'selective', on: boolean) => {
    if (key === 'on' && !on && !confirm(`¿Dejar de desplegar ${repo} desde el tablero?`)) return;
    void save({ deploy: { [key]: on } });
  };

  return (
    <Sec title="Despliegues">
      <Row
        label="Desplegar desde el tablero"
        desc="Un release de GitHub con el tag escrito a mano."
        ctl={<Switch on={Boolean(r.deploy)} data-ajdeploy="on" label="Despliegues" onToggle={() => deploy('on', !r.deploy)} />}
      />
      {r.deploy ? (
        <>
          <Row
            label="Pre-release primero"
            desc="QA antes de producción."
            ctl={
              <Switch on={r.deploy.prerelease} data-ajdeploy="prerelease" label="Pre-release" onToggle={() => deploy('prerelease', !r.deploy!.prerelease)} />
            }
          />
          <Row
            label={`Solo los ${w.change.many} que se elijan`}
            desc="En vez de todo lo mergeado desde el último release."
            ctl={
              <Switch
                on={r.deploy.selective}
                data-ajdeploy="selective"
                label={capital(`${w.change.many} elegidos`)}
                onToggle={() => deploy('selective', !r.deploy!.selective)}
              />
            }
          />
          <Row
            label="Despliegue automático de los pedidos"
            desc={
              <>
                Cada tick, los {w.change.many} de pedidos del portal mergeados salen solos en un release, sobre el último. El patrón del tag:{' '}
                <code>{'{major}'}</code>, <code>{'{minor}'}</code> y <code>{'{patch}'}</code> del último release (con <code>+1</code>), <code>{'{yyyy}'}</code>,{' '}
                <code>{'{mm}'}</code>, <code>{'{dd}'}</code> y <code>{'{n}'}</code>, el lote del día. Vacío: apagado.
                {r.deploy.selective ? '' : ` Necesita «Solo los ${w.change.many} que se elijan».`}
              </>
            }
            ctl={
              <input
                className="aj-in mono"
                data-ajdeploy="auto"
                defaultValue={r.deploy.auto ?? ''}
                placeholder="v{major}.{minor}.{patch+1}"
                disabled={!r.deploy.selective && !r.deploy.auto}
                aria-label="Patrón del tag del despliegue automático"
                ref={onCommit((el) => void save({ deploy: { auto: el.value.trim() || null } }))}
              />
            }
          />
        </>
      ) : null}
    </Sec>
  );
}
