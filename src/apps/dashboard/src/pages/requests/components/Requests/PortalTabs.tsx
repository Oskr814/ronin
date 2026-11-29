import { useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';

// The Pedidos | Usuarios tabs atop the portal's page; Usuarios, only for admins.
export function PortalTabs() {
  const shell = useShell();
  const session = useSession();
  return (
    <div className="doctabs pd-ptabs" role="tablist">
      <button className="doctab" role="tab" aria-selected="true" onClick={() => shell.openRequests()}>
        Pedidos <span className="c">{session.requestsTotal}</span>
      </button>
      {session.portalAdmin && (
        <button className="doctab" role="tab" title="Las cuentas del portal están en Ajustes → Usuarios" onClick={() => shell.openPortalAccounts()}>
          Usuarios ↗
        </button>
      )}
    </div>
  );
}
