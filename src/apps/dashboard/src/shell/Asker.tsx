import { useEffect, useState } from 'react';
import { api, Unauthorized, showLogin } from './state/api.js';
import { logout } from './state/routes.js';

// What someone with the role Pedidos sees (#1467), experimental. For now, that
// they're in: their requests come here in the next part, and until then
// they're in the portal.
export function Asker({ name }: { name: string }) {
  const [portalUrl, setPortalUrl] = useState<string | null>(null);
  useEffect(() => {
    api<{ portalUrl: string | null }>('/api/portal/me').then(
      (me) => setPortalUrl(me.portalUrl),
      (error) => {
        if (error instanceof Unauthorized) showLogin();
      },
    );
  }, []);

  return (
    <div className="login">
      <div className="login-card">
        <span className="seal seal-lg" aria-hidden="true">
          浪人
        </span>
        <h1>Mis pedidos</h1>
        <p>{name}, tu cuenta ya entra aquí. Por ahora, los pedidos se hacen y se siguen en el portal.</p>
        {portalUrl ? (
          <a className="btn" href={portalUrl}>
            Ir al portal
          </a>
        ) : null}
        <button type="button" className="linkish" onClick={() => void logout()}>
          Salir
        </button>
      </div>
    </div>
  );
}
