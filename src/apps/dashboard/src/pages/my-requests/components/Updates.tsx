import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ok } from '@ui/api-client.js';
import { client, ended, ME_KEY, UPDATES_KEY, type Change, type Me } from '../api.js';
import { Zoom } from './Zoom.js';

const day = (iso: string) => new Date(iso).toLocaleDateString('es', { day: 'numeric', month: 'long' });

// Novedades (#462): what changed lately in their applications, newest first
// and by day, as the portal's.
export function Updates() {
  const queryClient = useQueryClient();
  const { data, error } = useQuery({ queryKey: UPDATES_KEY, queryFn: () => ok(client.updates.$get()) });
  const [onlyMine, setOnlyMine] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const loaded = Boolean(data);
  useEffect(() => {
    if (error) ended(error);
  }, [error]);
  // Seen: nothing is new anymore, and its count goes.
  useEffect(() => {
    if (!loaded) return;

    queryClient.setQueryData<Me>(ME_KEY, (m) => (m ? { ...m, updates: 0 } : m));
    void ok(client.updates.seen.$post()).catch(() => {});
  }, [loaded, queryClient]);

  const changes = (data?.changes ?? []).filter((c) => !onlyMine || c.mine);
  const days = [...new Set(changes.map((c) => day(c.at)))];

  return (
    <div className="today pd">
      <h1>Novedades</h1>
      <p className="lead">Lo que cambió en tus aplicaciones en las últimas dos semanas.</p>
      <div className="pd-filters">
        <button aria-pressed={!onlyMine} onClick={() => setOnlyMine(false)}>
          Todas
        </button>
        <button aria-pressed={onlyMine} onClick={() => setOnlyMine(true)}>
          De mis pedidos
        </button>
      </div>
      {error && !loaded ? <p className="bad">{error.message}</p> : null}
      {loaded && !changes.length ? <p className="m">Todavía no hay novedades.</p> : null}
      {days.map((d) => (
        <section key={d} className="mr-day">
          <h2>{d}</h2>
          {changes
            .filter((c) => day(c.at) === d)
            .map((c, i) => (
              <Item key={i} c={c} zoom={setZoom} />
            ))}
        </section>
      ))}
      {zoom && <Zoom src={zoom} close={() => setZoom(null)} />}
    </div>
  );
}

function Item({ c, zoom }: { c: Change; zoom: (src: string) => void }) {
  return (
    <article className="pd-card">
      <h3>
        {c.app.name}
        {c.fix ? ' · Corrección' : ''}
        {c.mine ? ' · Tu pedido' : ''}
      </h3>
      <b>{c.title}</b>
      {c.text && <p>{c.text}</p>}
      {c.images.length > 0 && (
        <div className="mr-shots">
          {c.images.map((src, i) => (
            <button key={src} type="button" aria-label={`Ampliar la captura ${i + 1}`} onClick={() => zoom(src)}>
              <img src={src} alt={c.title} loading="lazy" />
            </button>
          ))}
        </div>
      )}
    </article>
  );
}
