import { useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Avatar } from '@apps/dashboard/src/pages/item/model.js';
import type { Detail } from '@apps/dashboard/src/pages/meetings/model.js';
import { Composer } from '@ui/components/conversation/Composer.js';
import { MessageView, Thread, type ThreadParts } from '@ui/components/conversation/Thread.js';
import type { Message } from '@ui/components/conversation/types.js';

// What was being written, per meeting, while the person is elsewhere.
const drafts = new Map<number, string>();

// The conversation over what ronin proposed out of a meeting (#841): the
// team asks for an adjustment, and ronin proposes it all again, resuming
// the session that read the notes. Until something of it is created.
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
  const by = new Map(d.messages.map((m) => [String(m.id), m.by]));
  const parts: ThreadParts = {
    avatar: (m) => (m.fromAgent ? <span className="av ronin">浪</span> : <Avatar login={by.get(m.id)} />),
    when,
    text: (m) => (m.text ? <div className="pre">{m.text}</div> : null),
    working: () => <span className="m">Ajustando lo propuesto…</span>,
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
    <div className="reu-conv">
      <h3>Ajustar con ronin</h3>
      {messages.length > 0 && (
        <Thread label={`Conversación sobre lo propuesto de R-${d.number}`}>
          {messages.map((m) => (
            <MessageView key={m.id} m={m} parts={parts} />
          ))}
        </Thread>
      )}
      {writes && (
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
          hint="Ctrl ↵ para enviar · ronin vuelve a proponer todo, con el ajuste"
        />
      )}
    </div>
  );
}
