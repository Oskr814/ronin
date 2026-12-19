import { useSession, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { canDo, openNewIssue } from '@apps/dashboard/src/shell/state.js';
import { useExpanded } from '@apps/dashboard/src/pages/item/Doc.js';
import { Avatar, sameLogin } from '@apps/dashboard/src/pages/item/model.js';
import { inChat, litRef, type ChatRef } from '@apps/dashboard/src/lib/chat/refs.js';
import { AddToChat } from '@apps/dashboard/src/shell/context/AddToChat.js';
import { isSending, SENDING, type SeenThread } from '../diff.js';
import { threadIssue } from '../model.js';
import type { ComposerT, FilesCtx } from '../types.js';

// A thread on the diff: GitHub's comments, then what the person's review
// adds (only they see it until they send it), and how to answer.
export function FileThread({ ctx, t, Composer }: { ctx: FilesCtx; t: SeenThread; Composer: ComposerT }) {
  const session = useSession();
  const w = useWords()(ctx.item.repo);
  const [expanded, setExpanded] = useExpanded();
  const key = `t:${t.url}`;
  // Resolved threads start folded, like on GitHub.
  const open = t.isResolved ? expanded.has(key) : !expanded.has(key);
  const where =
    t.subject === 'file'
      ? 'Sobre el archivo'
      : t.isOutdated || t.line === null
        ? `Línea ${t.originalLine ?? '?'}, en código que ya cambió`
        : `${t.startLine && t.startLine !== t.line ? `Líneas ${t.startLine}–${t.line}` : `Línea ${t.line}`}${t.side === 'LEFT' ? ', versión anterior' : ''}`;
  const me = session.me;
  const c = ctx.comp;
  const replying = Boolean(c && c.reply === t.id);
  const busy = ctx.busy.has(t.id);
  const count = t.comments.length + (t.pending?.length ?? 0);
  const chatable = canDo(ctx.item.repo, 'acciones');
  return (
    <details
      className={`dthread${t.mine ? ' mine' : ''}`}
      data-thread={t.id}
      open={open || replying || Boolean(t.pending)}
      onToggle={(e) => {
        // A thread's default is open unless resolved; what's kept is the change from it.
        setExpanded(key, e.currentTarget.open === t.isResolved);
      }}
    >
      <summary>
        <span>{where}</span>
        {t.isResolved && <span className="chip ok">resuelto</span>}
        {t.isOutdated && <span className="chip idle">desactualizado</span>}
        {t.pending && <span className="pendl">{t.mine ? 'en tu revisión' : `${t.pending.length} en tu revisión`}</span>}
        <span className="n">
          {count} {count === 1 ? 'comentario' : 'comentarios'}
        </span>
      </summary>
      {t.comments.map((x) => (
        <div
          key={x.id}
          className={`tc${isSending(x) ? ' sending' : ''}${inChat(ctx.item.id, `c:${x.id}`) ? ' inctx' : ''}${litRef() === `c:${x.id}` ? ' flash' : ''}`}
        >
          <Avatar login={x.author} />
          <div>
            <header>
              <b>{x.author || 'alguien'}</b>
              {sameLogin(x.author, ctx.ronin) && <span className="botl">bot</span>}
              {isSending(x) ? (
                <span className="chip idle">enviando…</span>
              ) : (
                <a href={x.url} target="_blank" rel="noopener">
                  {when(x.createdAt)}
                </a>
              )}
              {!isSending(x) && chatable && <AddToChat item={ctx.item.id} chatRef={threadRef(t, x)} />}
            </header>
            <Md text={x.body} repo={ctx.item.repo} />
          </div>
        </div>
      ))}
      {(t.pending ?? []).map((x) =>
        c?.edit === x.id ? (
          <Composer key={x.id} ctx={ctx} file={null} />
        ) : (
          <div key={x.id} className="tc pend" id={`p-${x.id}`}>
            <Avatar login={me} />
            <div>
              <header>
                <b>{me}</b>
                <span className="pendl">Pendiente</span>
                <span className="pact">
                  <button onClick={() => ctx.openComposer({ path: t.path, edit: x.id, text: x.body })}>Editar</button>
                  <button disabled={ctx.busy.has(x.id)} onClick={() => void ctx.deletePending(x.id)}>
                    Borrar
                  </button>
                </span>
              </header>
              <Md text={x.body} repo={ctx.item.repo} />
            </div>
          </div>
        ),
      )}
      {replying ? (
        <Composer ctx={ctx} file={null} />
      ) : (
        // A thread the review starts takes no replies or resolving until it's sent.
        // Nor one still on its way.
        !t.mine &&
        !t.id.startsWith(SENDING) && (
          <div className="tfoot">
            <button className="treply" onClick={() => ctx.openComposer({ path: t.path, reply: t.id, commentId: t.comments[t.comments.length - 1].id })}>
              Responder…
            </button>
            {(t.isResolved || ctx.resolvable) && (
              <button className="btn-s" disabled={busy} onClick={() => void ctx.resolve(t.id, !t.isResolved)}>
                {busy ? '…' : t.isResolved ? 'Reabrir' : 'Resolver conversación'}
              </button>
            )}
            {canDo(ctx.item.repo, 'acciones') && (
              <button
                className="btn-s"
                data-tissue={t.id}
                title="Abrir un issue nuevo con esta conversación"
                onClick={() => openNewIssue(ctx.item.repo, threadIssue(t, w))}
              >
                Crear issue
              </button>
            )}
          </div>
        )
      )}
    </details>
  );
}

// A comment of the thread, for the chat: who wrote it, where, and the thread up to it.
function threadRef(t: SeenThread, x: SeenThread['comments'][number]): ChatRef {
  const upTo = t.comments.slice(0, t.comments.indexOf(x) + 1);
  const line = t.line ?? t.originalLine;

  return {
    kind: 'comment',
    source: 'thread',
    id: x.id,
    thread: t.id,
    author: x.author,
    path: t.path,
    ...(line ? { line } : {}),
    url: x.url,
    said: upTo.map((c) => ({ author: c.author, body: c.body })),
  };
}
