import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { client, ok, type Me, type Update } from '../api.js';
import { MenuButton } from '../components/MenuButton.js';

// Novedades (#462), in the old changelog's format: the updates that are
// live, newest first, each with its date, a badge per app, its version,
// headline and description; and each one with its changes by section, as a
// timeline, with their screenshots. What the person asked for is marked.

const day = (iso: string) => new Date(iso).toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' });
export const updatePath = (u: Pick<Update, 'repo' | 'tag'>) => `/novedades/${u.repo}/${encodeURIComponent(u.tag)}`;
const SECTION: Record<string, string> = { nuevo: 'Nuevo', correcciones: 'Correcciones', otros: 'Otros' };

// Its own class: the conversation's messages already use .mine.
const Mine = () => <span className="up-tag">Tu pedido</span>;

function Meta({ u }: { u: Update }) {
  return (
    <>
      <div className="up-date">{day(u.at)}</div>
      <div className="up-meta">
        {u.apps.map((a) => <span key={a.app} className="up-badge" style={{ background: a.color }}>{a.name}</span>)}
        <span className="up-ver">{u.tag}</span>
      </div>
    </>
  );
}

export function Updates({ onMenu, onOpen }: { onMenu: () => void; onOpen: (path: string) => void }) {
  const updates = useQuery({ queryKey: ['updates'], queryFn: () => ok(client.updates.$get()) });
  // Opened: none is new anymore (the count beside Novedades goes).
  const queryClient = useQueryClient();
  useEffect(() => {
    queryClient.setQueryData<Me>(['me'], (m) => (m ? { ...m, updates: 0 } : m));
    void ok(client.updates.seen.$post()).catch(() => {});
  }, [queryClient]);
  return (
    <>
      <div className="top"><MenuButton onClick={onMenu} /><h2>Novedades</h2></div>
      <div className="content"><div className="content-in up-in">
        <p className="up-lead">Todo lo que cambió en tus aplicaciones, en orden cronológico.</p>
        {updates.isLoading ? null : updates.data?.length
          ? <div className="up-feed">{updates.data.map((u) => (
            <button key={`${u.repo}/${u.tag}`} className="up-entry" onClick={() => onOpen(updatePath(u))}>
              <Meta u={u} />
              <h2 className="up-title">{u.title}{u.mine > 0 && <Mine />}</h2>
              {u.description && <p className="up-desc">{u.description}</p>}
            </button>
          ))}</div>
          : <div className="note">Todavía no hay novedades de tus aplicaciones.</div>}
      </div></div>
    </>
  );
}

// An item's screenshots: two side by side, the rest behind "+N"; any opens
// the zoom.
function Gallery({ images, alt, onZoom }: { images: string[]; alt: string; onZoom: (src: string) => void }) {
  if (!images.length) return null;
  const shown = images.slice(0, 2);
  return (
    <div className="up-gallery">
      {shown.map((src, i) => (
        <button key={src} className="up-shot" aria-label={`Ampliar la captura ${i + 1} de ${images.length}`} onClick={() => onZoom(src)}>
          <img src={src} alt={alt} loading="lazy" />
          {i === 1 && images.length > 2 && <span className="up-more">+{images.length - 2}</span>}
        </button>
      ))}
    </div>
  );
}

export function UpdateView({ repo, tag, onMenu, onBack, onZoom }: { repo: string; tag: string; onMenu: () => void; onBack: () => void; onZoom: (src: string) => void }) {
  const [owner, name] = repo.split('/');
  const update = useQuery({ queryKey: ['update', repo, tag], queryFn: () => ok(client.updates[':owner'][':repo'][':tag'].$get({ param: { owner, repo: name, tag } })) });
  const u = update.data;
  // A single change: its headline, its text (the one with the detail) and its
  // screenshots, without a section and a timeline that only repeat them.
  const items = u?.sections.flatMap((s) => s.items) ?? [];
  const only = items.length === 1 ? items[0] : null;
  return (
    <>
      <div className="top"><MenuButton onClick={onMenu} /><h2>Novedades</h2></div>
      <div className="content"><div className="content-in up-in">
        <button className="up-back" onClick={onBack}>← Todas las novedades</button>
        {update.isError && <div className="note">Esta actualización no existe o no es de tus aplicaciones.</div>}
        {u && (
          <article>
            <Meta u={u} />
            <h1 className="up-h1">{u.title}{only?.mine && <Mine />}</h1>
            {only ? <>
              {(only.text ?? u.description) && <p className="up-lead big">{only.text ?? u.description}</p>}
              <Gallery images={only.images} alt={only.title} onZoom={onZoom} />
            </> : u.description && <p className="up-lead big">{u.description}</p>}
            {!only && u.sections.map((s) => (
              <section key={s.section} className="up-section">
                <h3>{SECTION[s.section] ?? s.section}</h3>
                <ul className="up-changes">{s.items.map((i, k) => (
                  <li key={k} className={i.mine ? 'is-mine' : ''}>
                    <div className="up-change-t"><b>{i.title}</b>{i.mine && <Mine />}</div>
                    {i.text && <p>{i.text}</p>}
                    <Gallery images={i.images} alt={i.title} onZoom={onZoom} />
                  </li>
                ))}</ul>
              </section>
            ))}
          </article>
        )}
      </div></div>
    </>
  );
}
