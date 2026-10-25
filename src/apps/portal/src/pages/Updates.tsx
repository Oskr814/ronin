import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { client, ok, type Me, type Update } from '../api.js';
import { MenuButton } from '../components/MenuButton.js';

// Novedades (#462): the updates that are live, of the apps the person can
// see, newest first; and each one, app by app. What they asked for is
// marked as theirs.

const day = (iso: string) => new Date(iso).toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' });
export const updatePath = (u: Pick<Update, 'repo' | 'tag'>) => `/novedades/${u.repo}/${encodeURIComponent(u.tag)}`;

// Its own class: the conversation's messages already use .mine.
const Mine = () => <span className="up-tag">Tu pedido</span>;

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
      <div className="content"><div className="content-in">
        <p>Lo que trae cada actualización de tus aplicaciones, cuando ya está en la aplicación.</p>
        {updates.isLoading ? null : updates.data?.length
          ? <div className="ups">{updates.data.map((u) => (
            <button key={`${u.repo}/${u.tag}`} className="up" onClick={() => onOpen(updatePath(u))}>
              <span className="up-h"><b>{u.apps.map((a) => a.name).join(', ')}</b><span className="up-d">{day(u.at)}</span></span>
              <span className="up-s">{u.apps.map((a) => a.summary).filter(Boolean).join(' ') || u.apps.flatMap((a) => a.items.map((i) => i.title)).join(' · ')}</span>
              {u.mine > 0 && <span className="up-m"><Mine />{u.mine > 1 ? ` ×${u.mine}` : ''}</span>}
            </button>
          ))}</div>
          : <div className="note">Todavía no hay novedades de tus aplicaciones.</div>}
      </div></div>
    </>
  );
}

export function UpdateView({ repo, tag, onMenu, onBack }: { repo: string; tag: string; onMenu: () => void; onBack: () => void }) {
  const [owner, name] = repo.split('/');
  const update = useQuery({ queryKey: ['update', repo, tag], queryFn: () => ok(client.updates[':owner'][':repo'][':tag'].$get({ param: { owner, repo: name, tag } })) });
  const u = update.data;
  return (
    <>
      <div className="top"><MenuButton onClick={onMenu} /><button className="btn" onClick={onBack}>← Novedades</button><h2>{u ? `Actualización del ${day(u.at)}` : 'Actualización'}</h2></div>
      <div className="content"><div className="content-in">
        {update.isError && <div className="note">Esta actualización no existe o no es de tus aplicaciones.</div>}
        {u && u.apps.map((a) => (
          <section key={a.app} className="up-app">
            <h3>{a.name}</h3>
            {a.summary && <p>{a.summary}</p>}
            {!u.written && <p>Trae estos pedidos:</p>}
            <ul className="up-items">{a.items.map((i, k) => (
              <li key={k} className={i.mine ? 'is-mine' : ''}><div><b>{i.title}</b>{i.mine && <Mine />}</div>{i.text && <span>{i.text}</span>}</li>
            ))}</ul>
          </section>
        ))}
      </div></div>
    </>
  );
}
