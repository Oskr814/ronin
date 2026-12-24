import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useRef, useState } from 'react';
import { client, ok, type Change, type Me } from '../api.js';
import { MenuButton } from '../components/MenuButton.js';

// Novedades (#462): one list of what changed lately in their apps, newest
// first and by day, without the releases' numbers or pages. Each change
// says its app, whether it's a fix, and whether it's theirs, with its
// screenshots; filters by app and by their requests. A line marks what came
// out since their last visit. The email's link (/novedades/<repo>/<tag>)
// opens the list on that release's changes.

const DAY_MS = 86_400_000;
const dayKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA');
function dayLabel(iso: string, now = new Date()): [string, string] {
  const date = new Date(iso);
  const full = date.toLocaleDateString('es', { day: 'numeric', month: 'long' });
  if (dayKey(iso) === dayKey(now.toISOString())) return ['Hoy', full];
  if (dayKey(iso) === dayKey(new Date(now.getTime() - DAY_MS).toISOString())) return ['Ayer', full];
  return [full, String(date.getFullYear())];
}

// A change's screenshots: two side by side, the rest behind "+N"; any opens
// the zoom.
function Gallery({ images, alt, onZoom }: { images: string[]; alt: string; onZoom: (src: string) => void }) {
  if (!images.length) return null;
  return (
    <div className="up-gallery">
      {images.slice(0, 2).map((src, i) => (
        <button key={src} className="up-shot" aria-label={`Ampliar la captura ${i + 1} de ${images.length}`} onClick={() => onZoom(src)}>
          <img src={src} alt={alt} loading="lazy" />
          {i === 1 && images.length > 2 && <span className="up-more">+{images.length - 2}</span>}
        </button>
      ))}
    </div>
  );
}

function ChangeItem({ c, lit, onZoom }: { c: Change; lit: boolean; onZoom: (src: string) => void }) {
  return (
    <article className={`up-ch${lit ? ' lit' : ''}`} data-release={`${c.repo}/${c.tag}`}>
      <div className="up-meta">
        <span className="up-badge" style={{ background: c.app.color }}>
          {c.app.name}
        </span>
        {c.fix && <span className="up-fix">Corrección</span>}
        {/* Its own class: the conversation's messages already use .mine. */}
        {c.mine && <span className="up-tag">Tu pedido</span>}
      </div>
      <h4>{c.title}</h4>
      {c.text && <p>{c.text}</p>}
      <Gallery images={c.images} alt={c.title} onZoom={onZoom} />
    </article>
  );
}

export function Updates({ release, onMenu, onZoom }: { release?: { repo: string; tag: string }; onMenu: () => void; onZoom: (src: string) => void }) {
  const updates = useQuery({ queryKey: ['updates'], queryFn: () => ok(client.updates.$get()) });
  const [app, setApp] = useState<string | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);
  const queryClient = useQueryClient();
  const loaded = Boolean(updates.data);
  // Opened: nothing is new anymore (the count beside Novedades goes) — once
  // the list came, so it still knows where their last visit ended.
  useEffect(() => {
    if (!loaded) return;
    queryClient.setQueryData<Me>(['me'], (m) => (m ? { ...m, updates: 0 } : m));
    void ok(client.updates.seen.$post()).catch(() => {});
  }, [loaded, queryClient]);
  // From the email: to that release's changes.
  const list = useRef<HTMLDivElement>(null);
  const wanted = release ? `${release.repo}/${release.tag}` : null;
  useEffect(() => {
    if (!loaded || !wanted) return;
    list.current?.querySelector(`[data-release="${CSS.escape(wanted)}"]`)?.scrollIntoView({ block: 'start' });
  }, [loaded, wanted]);

  const all = updates.data?.changes ?? [];
  const seenAt = updates.data?.seenAt ?? '';
  const apps = [...new Map(all.map((c) => [c.app.app, c.app])).values()];
  const shown = all.filter((c) => (!app || c.app.app === app) && (!onlyMine || c.mine));
  // Where what's new to them ends: after the last change since their visit, if older ones follow.
  const lastNew = shown.findLastIndex((c) => c.at > seenAt);
  const missing = wanted && loaded && !all.some((c) => `${c.repo}/${c.tag}` === wanted);
  return (
    <>
      <div className="top">
        <MenuButton onClick={onMenu} />
        <h2>Novedades</h2>
      </div>
      <div className="content">
        <div className="content-in up-in">
          <p className="up-lead">Lo último que cambió en tus aplicaciones. Aquí quedan los cambios de las últimas dos semanas.</p>
          {missing && <div className="note">Esa actualización ya no está en la lista: salió hace más de dos semanas.</div>}
          {all.length > 0 && (
            <div className="up-bar" role="group" aria-label="Filtrar">
              {apps.length > 1 && (
                <button className="up-chip" aria-pressed={!app} onClick={() => setApp(null)}>
                  Todas
                </button>
              )}
              {apps.length > 1 &&
                apps.map((a) => (
                  <button key={a.app} className="up-chip" aria-pressed={app === a.app} onClick={() => setApp(app === a.app ? null : a.app)}>
                    <span className="up-sw" style={{ background: a.color }} />
                    {a.name}
                  </button>
                ))}
              <button className="up-chip up-mine" aria-pressed={onlyMine} onClick={() => setOnlyMine(!onlyMine)}>
                Solo mis pedidos
              </button>
            </div>
          )}
          {updates.isLoading ? null : !all.length ? (
            <div className="note">Todavía no hay novedades de tus aplicaciones.</div>
          ) : (
            <div className="up-feed" ref={list}>
              {shown.length ? (
                shown.map((c, i) => (
                  <Fragment key={`${c.repo}/${c.tag}/${i}`}>
                    {(i === 0 || dayKey(c.at) !== dayKey(shown[i - 1].at)) &&
                      (() => {
                        const [a, b] = dayLabel(c.at);
                        return (
                          <div className="up-day">
                            <b>{a}</b>
                            <span>{b}</span>
                          </div>
                        );
                      })()}
                    <ChangeItem c={c} lit={`${c.repo}/${c.tag}` === wanted} onZoom={onZoom} />
                    {i === lastNew && i < shown.length - 1 && <div className="up-since">Hasta aquí lo que salió desde tu última visita</div>}
                  </Fragment>
                ))
              ) : (
                <p className="up-lead">No hay cambios con este filtro en las últimas dos semanas.</p>
              )}
              {shown.length > 0 && <p className="up-end">Los cambios de hace más de dos semanas ya no aparecen aquí.</p>}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
