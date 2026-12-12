import { when } from '@apps/dashboard/src/lib/format.js';
import { firstName, type Detail, type Message } from '@apps/dashboard/src/pages/requests/model.js';
import { Conversation } from '@ui/components/conversation/Conversation.js';
import { MessageView, type ThreadParts } from '@ui/components/conversation/Thread.js';
import { Interview } from './Interview.js';
import { TeamWrite } from './TeamWrite.js';
import { Thumbs } from './Thumbs.js';

// A request's conversation, in the conversation every talk with ronin
// shares (#841, #964): ronin's answers as text, the team's messages (#353)
// in a bubble on the left, the person's on the right; the team's box at the foot.

export function Chat({ d }: { d: Detail }) {
  const parts = (m: Message): ThreadParts => ({
    when,
    note: () => (m.to === 'team' ? 'al equipo' : m.from === 'team' ? 'del equipo' : null),
    text: () => (
      <>
        {m.text && <div className="pre">{m.text}</div>}
        <Interview m={m} />
        <Thumbs d={d} m={m} />
      </>
    ),
  });

  return (
    <Conversation
      className="pd-conv"
      label="Conversación del pedido"
      head={
        <p className="m pd-note">
          Lo mismo que ve {firstName(d.person)} en el portal
          {d.messages.some((m) => m.from === 'team') ? ', donde los mensajes del equipo van firmados «Equipo de desarrollo»' : ''}.
        </p>
      }
      composer={<TeamWrite d={d} />}
    >
      {d.messages.map((m) => (
        <MessageView
          key={m.id}
          m={{
            id: String(m.id),
            author: m.from === 'team' ? (m.by ?? 'El equipo') : m.from === 'ronin' ? 'ronin' : d.person,
            fromAgent: m.from === 'ronin',
            team: m.from === 'team',
            at: m.at,
            text: m.text,
            status: 'done',
          }}
          parts={parts(m)}
        />
      ))}
    </Conversation>
  );
}
