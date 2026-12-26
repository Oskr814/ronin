import { missingText } from '@apps/dashboard/src/lib/integrations.js';
import type { Integrations as IntegrationsData } from '@apps/dashboard/src/pages/settings/model.js';

// What ronin needs, and the key: on the workspace's pages. One still being
// set up (#1438) isn't stopped: the tour or its bar say what's next.
export function Missing({ x }: { x: IntegrationsData }) {
  return (
    <>
      {x.ready || x.worked === false ? null : (
        <div className="int-missing" role="status">
          <b>No se toma trabajo.</b> Falta {missingText(x.missing)}.
        </div>
      )}
      {x.key ? null : (
        <div className="int-missing" role="status">
          Sin <code>RONIN_CONNECTIONS_KEY</code> en <code>.env</code> no se puede guardar ni abrir ninguna credencial. La genera{' '}
          <code>scripts/docker.sh init</code> (o <code>scripts/local.sh</code> en modo personal); después hay que reiniciar la instalación.
        </div>
      )}
    </>
  );
}
