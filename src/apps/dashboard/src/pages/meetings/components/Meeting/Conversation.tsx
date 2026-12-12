import { useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { Detail } from '@apps/dashboard/src/pages/meetings/model.js';
import { Composer } from '@ui/components/conversation/Composer.js';
import { Conversation as Chat } from '@ui/components/conversation/Conversation.js';
import { MessageView, type ThreadParts } from '@ui/components/conversation/Thread.js';
import { Working } from '@ui/components/conversation/Working.js';
import type { Message } from '@ui/components/conversation/types.js';

// What was being written, per meeting, while the person is elsewhere.
const drafts = new Map<number, string>();

// The conversation over what ronin proposed out of a meeting (#841), in the
// conversation every talk with ronin shares (#964): the team asks for an
// adjustment, and ronin proposes it all again, resuming the session that
// read the notes. Until something of it is created.
export function Conversation({ d, onDone }: { d: Detail; onDone: () => Promise<unknown> }) {
  const shell = useShell();
  const me = useSession();
  const [text, setText] = useState(() => drafts.get(d.number) ?? '');
  const [sending, setSending] = useState(false);
  const working = (d.status === 'pending' || d.status === 'reading') && d.messages.at(-1)?.from === 'person';
  const writes = d.adjustable && me.can(d.repo, 'aprobar');
  if (!d.messages.length && !writes) return null;

  const messages: Message[] = d.messages.map((m) => ({
    id: String(m.id),
    author: m.from === 'ronin' ? 'ronin' : (m.by ?? 'El equipo'),
    fromAgent: m.from === 'ronin',
    at: m.at,
    text: m.text,
    status: 'done',
  }));
  if (working) messages.push({ id: 'working', author: 'ronin', fromAgent: true, at: d.messages.at(-1)!.at, text: '', status: 'working' });
  const parts: ThreadParts = {
    when,
    text: (m) => (m.text ? <div className="pre">{m.text}</div> : null),
    working: (m) => <Working steps={[]} since={m.at} phrases={ADJUSTING} />,
  };
  const send = async () => {
    const said = text.trim();
    if (sending || !said) return;

    setSending(true);
    try {
      await ok(client.api.meetings[':n'].messages.$post({ param: { n: String(d.number) }, json: { text: said } }));
      setText('');
      drafts.delete(d.number);
      shell.toast(`Listo: ronin ajusta lo propuesto de R-${d.number}.`);
    } catch (e) {
      shell.toast(`No se pudo: ${(e as Error).message}`);
    }
    setSending(false);
    await onDone();
  };

  return (
    <Chat
      className="reu-conv"
      label={`Conversación sobre lo propuesto de R-${d.number}`}
      head={<h3>Ajustar con ronin</h3>}
      composer={
        writes && (
          <Composer
            id="meeting-text"
            text={text}
            onText={(value) => {
              setText(value);
              drafts.set(d.number, value);
            }}
            onSend={() => void send()}
            sendKey="ctrl-enter"
            placeholder="¿Qué le cambiarías a lo propuesto? Por ejemplo: junta los dos issues del reporte"
            label="Pedir un ajuste a ronin"
            disabled={sending}
            canSend={Boolean(text.trim())}
            maxLength={4000}
            hint="ronin vuelve a proponer todo, con el ajuste"
          />
        )
      }
    >
      {messages.map((m) => (
        <MessageView key={m.id} m={m} parts={parts} />
      ))}
    </Chat>
  );
}

// While it adjusts: what it does, in words.
const ADJUSTING = ['Leyendo el pedido', 'Ajustando lo propuesto', 'Revisando las notas'];
