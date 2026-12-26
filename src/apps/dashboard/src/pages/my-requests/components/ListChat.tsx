import { useEffect, useRef } from 'react';
import { ok } from '@ui/api-client.js';
import { Conversation } from '@ui/components/conversation/Conversation.js';
import { MessageView } from '@ui/components/conversation/Thread.js';
import { client, params, useRequest, WORKING, type AskApp, type Me } from '../api.js';
import { appFor, appKey, hhmm } from '../model.js';
import { useAct } from '../useAct.js';
import { listDraft, requestDraft, type Talk, type Waiting } from '../talk.js';
import type { Sent } from '../useSent.js';
import { Box } from './Box.js';
import { Column } from './Column.js';
import { History, type Others } from './History.js';
import { Messages } from './Messages.js';

// The chat beside the list (#1467): what's written here
// starts a conversation, which is a request once something is asked.
// Which application it's for comes from the text, or is asked. While it's
// read, the answer comes here, and stays here when it was only a question;
// what turned out to be a request opens on its page. Its menu starts another meanwhile.
export function ListChat({ me, sent, chat, others, open }: { me: Me; sent: Sent; chat: Talk; others: Others; open: (n: number) => void }) {
  const { talk, setTalk, waiting, setWaiting } = chat;
  const { act, sending, error, setError } = useAct();
  const { data: asked } = useRequest(talk);
  // Taken back as it was sent, there's no conversation.
  const d = asked?.status === 'cancelled' ? undefined : asked;
  const scroller = useRef<HTMLDivElement>(null);
  // Each request keeps what's being written to it, here and on its page.
  const draftKey = d ? requestDraft(me.email, d.number) : listDraft(me.email);
  const isRequest = d && !d.talk ? d.number : null;
  useEffect(() => {
    if (isRequest === null) return;

    setTalk(null);
    open(isRequest);
  }, [isRequest, open, setTalk]);

  const ask = async (app: AskApp, text: string, images: string[]) => {
    const made = await act(() => ok(client.requests.$post({ json: { repo: app.repo, app: app.app, text, images } })));
    if (!made) return false;

    setWaiting(null);
    setTalk(made.number);
    sent.hold(made, listDraft(me.email), { text, images }, requestDraft(me.email, made.number));

    return true;
  };
  const send = async (text: string, images: string[]) => {
    if (d) {
      const next = await act(() => ok(client.requests[':n'].messages.$post({ ...params(d.number), json: { text, images } })));
      if (next) sent.hold(next, draftKey, { text, images });

      return next !== null;
    }

    const app = appFor(text, me.apps);
    if (app) return ask(app, text, images);
    setWaiting({ text, images, at: new Date().toISOString() });

    return true;
  };

  const over = me.today.used >= me.today.limit;
  const why = !me.apps.length
    ? 'Todavía no tienes aplicaciones habilitadas. El equipo las habilita.'
    : over && !d
      ? `Llegaste al tope de ${me.today.limit} ${me.today.limit === 1 ? 'pedido' : 'pedidos'} por hoy. Mañana se puede pedir más.`
      : null;
  // As many as can be worked at once: this one is written, and waits.
  const full = !d && others.rows.filter((r) => WORKING.includes(r.status)).length >= me.atOnce;
  const busy = sending || waiting !== null;
  const stop = () => act(() => ok(client.requests[':n'].stop.$post(params(d!.number))));
  const composer = (
    <div className="ctx-foot">
      {why ? (
        <p className="ctx-ro">{why}</p>
      ) : (
        <>
          {full && (
            <p className="mr-full" role="status">
              Se está trabajando en {me.atOnce} {me.atOnce === 1 ? 'pedido' : 'pedidos'}, el máximo a la vez. Este se puede enviar cuando termine uno.
            </p>
          )}
          <Box
            draftKey={draftKey}
            placeholder={d?.interruptible ? 'Agrega o corrige algo' : d ? 'Escribe un mensaje' : 'Cuenta qué necesitas y en qué pantalla'}
            label="Enviar"
            sending={busy}
            blocked={full}
            error={error ?? sent.error}
            setError={setError}
            onSend={send}
            onStop={d?.interruptible ? () => void stop() : undefined}
            onEdit={d && sent.held?.n === d.number ? () => void sent.edit() : undefined}
          />
        </>
      )}
    </div>
  );
  const started = Boolean(d || waiting);

  return (
    <Column title="Chat" tools={<History others={others} current={d?.number ?? null} started={started} />} scroller={scroller}>
      <Conversation label="Chat" composer={composer} {...(started ? {} : { start: { title: '¿Qué necesitas cambiar?' } })}>
        {d ? (
          <Messages d={d} name={me.name} sent={sent} open={others.open} />
        ) : (
          waiting && (
            <WhichApp waiting={waiting} name={me.name} apps={me.apps} sending={sending || full} pick={(app) => void ask(app, waiting.text, waiting.images)} />
          )
        )}
      </Conversation>
    </Column>
  );
}

function WhichApp({ waiting, name, apps, sending, pick }: { waiting: Waiting; name: string; apps: AskApp[]; sending: boolean; pick: (app: AskApp) => void }) {
  return (
    <>
      <MessageView
        m={{ id: 'w', author: name, fromAgent: false, at: waiting.at, text: waiting.text, status: 'done' }}
        parts={{ when: hhmm, text: (m) => (m.text ? <p className="mr-text">{m.text}</p> : null) }}
      />
      <div className="msg ai">
        <div className="body">
          <div className="ask">
            <p className="lbl">Te toca responder</p>
            <p className="q">¿En qué aplicación es?</p>
            <div className="spec-chips" aria-label="Aplicaciones">
              {apps.map((a) => (
                <button key={appKey(a)} type="button" className="btn-s" disabled={sending} onClick={() => pick(a)}>
                  {apps.some((b) => b !== a && b.name === a.name) ? `${a.org} · ${a.name}` : a.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
