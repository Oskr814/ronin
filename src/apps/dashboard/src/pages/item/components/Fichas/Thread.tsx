import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, type Exploration } from '@apps/dashboard/src/api.js';
import { type ItemView, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { leadIcon } from '@apps/dashboard/src/lib/lead-icon.js';
import { fichaKey, pedidosOf, postFichaComment, type FindingCard } from '@apps/dashboard/src/pages/item/fichas.js';
import { Avatar, sameLogin } from '@apps/dashboard/src/pages/item/model.js';
import { githubWebUrl } from '@apps/dashboard/src/lib/github-web.js';

// What's written in each finding's box, by finding. Kept while the person is elsewhere.
const drafts = new Map<string, string>();

// The finding's thread, and a box to comment on it, as on its file in
// "Files changed".
export function Thread({ v, data, f }: { v: ItemView; data: Exploration; f: FindingCard }) {
  const shell = useShell();
  const session = useSession();
  const { item } = v;
  const key = fichaKey(f);
  const [text, setText] = useState(drafts.get(key) ?? '');
  const queryClient = useQueryClient();
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(drafts.get(key) ?? ''), [key]);
  // A comment that comes in pushes the box down: it stays in sight while
  // it's being written in, as the focus put back on it did when the tab was
  // drawn again from scratch.
  const count = f.comments.length;
  useLayoutEffect(() => {
    const box = area.current;
    if (!box || document.activeElement !== box) return;
    box.blur();
    box.focus();
  }, [count]);
  const roots = f.comments.filter((c) => !c.replyTo || !f.comments.some((o) => o.id === c.replyTo));
  // The threads on GitHub, and what was asked from the tablero (#446) with
  // ronin's answers, by when each started.
  const asked = pedidosOf(data, f);
  const groups = [
    ...roots.map((root) => ({
      at: root.createdAt,
      key: `c${root.id}`,
      el: [root, ...f.comments.filter((c) => c.replyTo === root.id)].map((c) => (
        <article key={c.id} className={`cm${sameLogin(c.author, data.ronin) ? ' bot' : ''}${c.replyTo ? ' reply' : ''}${c.id < 0 ? ' pending' : ''}`}>
          <header>
            <Avatar login={c.author} />
            <b>{c.author}</b>
            {c.id < 0 ? (
              <span className="chip idle">enviando…</span>
            ) : c.url ? (
              <a href={c.url} target="_blank" rel="noopener">
                {when(c.createdAt)}
              </a>
            ) : (
              <span>{when(c.createdAt)}</span>
            )}
          </header>
          <Md text={c.body} repo={item.repo} />
        </article>
      )),
    })),
    ...asked.map((p) => ({
      at: p.createdAt,
      key: `p${p.id}`,
      el: [
        <article key={`p${p.id}`} className="cm" data-pedido={p.id}>
          <header>
            <Avatar login={p.requestedBy} />
            <b>{p.requestedBy}</b>
            <span>{when(p.createdAt)}</span>
            <span className="chip idle">desde el tablero</span>
            {(p.status === 'queued' || p.status === 'running') && <span className="chip run">ronin está en eso</span>}
          </header>
          <Md text={String(p.args.body ?? p.args.text ?? '')} repo={item.repo} />
        </article>,
        ...p.messages.map((m, i) => {
          const lead = leadIcon(m.text);
          return (
            <article key={`p${p.id}-${i}`} className="cm bot reply">
              <header>
                <Avatar login={data.ronin} />
                <b>{data.ronin}</b>
                {lead.icon}
                <span>{when(m.at)}</span>
              </header>
              <Md text={lead.text} repo={item.repo} />
            </article>
          );
        }),
      ],
    })),
  ].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  const talked = f.comments.length + asked.length;
  const files = /^[\w.-]+\/[\w.-]+$/.test(item.repo) ? githubWebUrl(`${item.repo}/pull/${item.number}`) : null;
  // Optimistic (#368): in the thread at once, as being sent, with the box
  // free; out of it, and its text back in the box, if GitHub says no.
  const send = async () => {
    const said = text.trim();
    if (!said) return area.current?.focus();
    const queryKey = ['exploration', item.id];
    const before = queryClient.getQueryData<Exploration>(queryKey);
    await queryClient.cancelQueries({ queryKey });
    const comment = { id: -Date.now(), author: session.me, body: said, createdAt: new Date().toISOString() };
    if (before)
      queryClient.setQueryData<Exploration>(queryKey, {
        ...before,
        fichas: before.fichas.map((x) => (fichaKey(x) === key ? { ...x, comments: [...x.comments, comment] } : x)),
      });
    drafts.delete(key);
    setText('');
    try {
      const done = await postFichaComment(item.id, key, 'comentar', said, false);
      shell.toast(`Comentaste en ${key.split('/')[1]}. ronin lo va a aplicar y te responde en el hilo.`, 'url' in done ? done.url : undefined);
      await queryClient.invalidateQueries({ queryKey });
    } catch (e) {
      if (before) queryClient.setQueryData(queryKey, before);
      if (!drafts.get(key)) {
        drafts.set(key, said);
        setText(said);
      }
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      shell.toast(`No se pudo comentar: ${(e as Error).message}`);
    }
  };
  return (
    <div className="fthread">
      <h3>
        Conversación <span className="m">{talked ? `${talked} ${talked === 1 ? 'comentario' : 'comentarios'} en la ficha` : 'nadie comentó esta ficha'}</span>
      </h3>
      {groups.length > 0 && <div className="cms">{groups.flatMap((g) => g.el)}</div>}
      <div className="composer">
        <textarea
          id="fcomment"
          ref={area}
          rows={3}
          maxLength={4000}
          placeholder="Comentar en la ficha… ronin lo lee como en GitHub: puede rechazarla, corregirla, abrir un issue o responder."
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            drafts.set(key, e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send();
          }}
        />
        <div className="cf">
          <span>
            Comentas como {session.me} sobre el archivo de la ficha
            {files && (
              <>
                , en{' '}
                <a href={`${files}/files`} target="_blank" rel="noopener">
                  “Files changed”
                </a>
              </>
            )}
            .
          </span>
          <button className="btn-s" id="fcomment-send" onClick={() => void send()}>
            Comentar
          </button>
        </div>
      </div>
    </div>
  );
}
