import { when } from '@apps/dashboard/src/lib/format.js';
import { firstName, type Detail, type Message } from '@apps/dashboard/src/pages/requests/model.js';
import { Interview } from './Interview.js';
import { TeamWrite } from './TeamWrite.js';
import { Thumbs } from './Thumbs.js';

// Who wrote it: the person (to ronin, or to the team), ronin, or someone of
// the team (#353), whom the person sees as «Equipo de desarrollo».
const author = (d: Detail, m: Message) =>
  m.from === 'team' ? `${m.by ?? 'El equipo'}, del equipo` : m.from === 'ronin' ? 'ronin' : m.to === 'team' ? `${d.person}, al equipo` : d.person;

export function Chat({ d }: { d: Detail }) {
  return (
    <>
      <p className="m pd-note">
        Lo mismo que ve {firstName(d.person)} en el portal
        {d.messages.some((m) => m.from === 'team') ? ', donde los mensajes del equipo van firmados «Equipo de desarrollo»' : ''}.
      </p>
      <div className="pd-chat">
        {d.messages.map((m) => (
          <div key={m.id} className={`msg ${m.from}`}>
            <div className="w">
              {author(d, m)} · {when(m.at)}
            </div>
            {m.text}
            <Interview m={m} />
            <Thumbs d={d} m={m} />
          </div>
        ))}
      </div>
      <TeamWrite d={d} />
    </>
  );
}
