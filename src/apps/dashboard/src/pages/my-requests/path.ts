import { useCallback, useEffect, useState } from 'react';

// Where someone with the role Pedidos is (#1467), by the address: their
// list (/ or /pedidos), one request (/pedidos/<n>) or Novedades
// (/novedades). Any other path of the dashboard is their list.
export type Place = { page: 'list' } | { page: 'request'; n: number } | { page: 'updates' };

export function placeOf(path: string): Place {
  const n = /^\/pedidos\/(\d+)$/.exec(path)?.[1];
  if (n) return { page: 'request', n: Number(n) };

  return path === '/novedades' ? { page: 'updates' } : { page: 'list' };
}

export function usePlace(): [Place, (path: string) => void] {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const back = () => setPath(location.pathname);
    addEventListener('popstate', back);

    return () => removeEventListener('popstate', back);
  }, []);
  const go = useCallback((to: string) => {
    if (location.pathname !== to) history.pushState(null, '', to);
    setPath(to);
  }, []);

  return [placeOf(path), go];
}
