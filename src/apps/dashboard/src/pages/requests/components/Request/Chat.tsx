import { when } from '@apps/dashboard/src/lib/format.js';
import { Avatar } from '@apps/dashboard/src/pages/item/model.js';
import { firstName, type Detail, type Message } from '@apps/dashboard/src/pages/requests/model.js';
import { MessageView, Thread, type ThreadParts } from '@ui/components/conversation/Thread.js';
import { Interview } from './Interview.js';
import { TeamWrite } from './TeamWrite.js';
import { Thumbs } from './Thumbs.js';

// A request's conversation, in the chat every conversation with ronin
// shares (#841): ronin on the left, with the team's messages (#353); the
// person on the right.
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');

export function Chat({ d }: { d: Detail }) {
  const parts = (m: Message): ThreadParts => ({
    avatar: () =>
      m.from === 'ronin' ? (
        <span className="av ronin">浪</span>
      ) : m.from === 'team' ? (
        <Avatar login={m.by} />
      ) : (
        <span className="av person">{initials(d.person)}</span>
      ),
    when,
    note: () => (m.to === 'team' ? 'al equipo' : m.from === 'team' ? 'del equipo' : null),
    text: () => (
      <>
        {m.text && <div className="pre">{m.text}</div>}
        <Interview m={m} />
        <Thumbs d={d} m={m} />
      </>
    ),
    working: () => null,
  });

  return (
    <>
      <p className="m pd-note">
        Lo mismo que ve {firstName(d.person)} en el portal
        {d.messages.some((m) => m.from === 'team') ? ', donde los mensajes del equipo van firmados «Equipo de desarrollo»' : ''}.
      </p>
      <Thread label="Conversación del pedido">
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
      </Thread>
      <TeamWrite d={d} />
    </>
  );
}
