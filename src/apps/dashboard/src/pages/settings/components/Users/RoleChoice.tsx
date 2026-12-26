import type { PortalUser } from '@apps/dashboard/src/pages/settings/model.js';

// The role of an account that asks (#1467): Usuario, only in the portal, or
// Pedidos, in the dashboard too. Without the setting there's nothing to
// choose, but a role given before can be taken away.
export function RoleChoice({ u, available, busy, choose }: { u: PortalUser; available: boolean; busy: boolean; choose: (asks: boolean) => void }) {
  const asks = Boolean(u.asksInDashboard);
  if (!available && !asks) return <span className="aj-pill user">Usuario</span>;

  return (
    <div className="aj-seg">
      <button data-ajasks="no" aria-pressed={!asks} disabled={busy} onClick={() => asks && choose(false)}>
        Usuario
      </button>
      <button data-ajasks="yes" aria-pressed={asks} disabled={busy || !available} onClick={() => !asks && choose(true)}>
        Pedidos
      </button>
    </div>
  );
}
