import { useState } from 'react';
import { pairsOf } from '@ui/components/Compare.js';
import { MessageView } from '@ui/components/conversation/Thread.js';
import type { Message, MessageStatus } from '@ui/components/conversation/types.js';
import { cleanMarkdown } from '@ui/markdown.js';
import { Pairs } from '@apps/dashboard/src/pages/requests/components/Pairs.js';
import { WORKING, type AskMessage, type Detail } from '../api.js';
import { hhmm, summaryRows } from '../model.js';
import type { Sent } from '../useSent.js';
import { Agreed } from './Agreed.js';
import { Questions } from './Questions.js';
import { SameButtons, Similar } from './Similar.js';
import { Zoom } from './Zoom.js';

const TEAM = 'Equipo de desarrollo';
const PHRASES: Record<string, string[]> = {
  thinking: ['Leyendo tu pedido', 'Revisando la aplicación'],
  minor: ['Armando el prototipo', 'Siguiendo el diseño de la aplicación'],
  reproducing: ['Reproduciendo el error', 'Siguiendo tus pasos'],
};

// Not a request yet: it may be only a question.
const TALKING = ['Leyendo lo que escribiste', 'Revisando la aplicación'];

// A request's messages, in the conversation every page shares (#964): the
// person's on the right, the team's on the left with its name, and the
// questions inside the answer that asks them.
export function Messages({ d, name, sent, open }: { d: Detail; name: string; sent: Sent; open: (n: number) => void }) {
  const last = d.messages.filter((m) => m.from === 'ronin').at(-1);
  const asker = d.asker;

  return (
    <>
      {d.messages.map((m) => {
        // How they sent it on: a mark of the conversation, not something they wrote.
        const mark = markOf(m, asker !== null);
        const status: MessageStatus = mark ? 'notice' : 'done';
        const shown: Message = {
          id: String(m.id),
          author: m.from === 'team' ? TEAM : (asker ?? name),
          fromAgent: m.from === 'ronin',
          // On the left too: someone else's.
          team: m.from === 'team' || (asker !== null && m.from === 'person'),
          at: m.at,
          text: mark ?? m.text,
          status,
        };

        return (
          <MessageView
            key={m.id}
            m={shown}
            parts={{
              when: hhmm,
              note: () => noteOf(m),
              action: () =>
                sent.held?.n === d.number && sent.held.message === m.id ? (
                  <button type="button" className="link edit-sent" title="Volver a la caja antes de que se lea (Esc)" onClick={() => void sent.edit()}>
                    Editar
                  </button>
                ) : null,
              text: () => <Said m={m} asks={d.asksIfSame && m === last} open={open} />,
              below: () => (
                <>
                  <Images m={m} />
                  {d.asksIfSame && m === last && <SameButtons n={d.number} />}
                  {m.questions && <Questions key={m.id} d={d} m={m} open={!asker && d.status === 'interviewing' && m === last} />}
                </>
              ),
            }}
          />
        );
      })}
      {WORKING.includes(d.status) && (
        <MessageView
          m={{ id: 'working', author: '', fromAgent: true, at: d.messages.at(-1)?.at ?? d.updatedAt, text: '', status: 'working', steps: d.doing }}
          parts={{ when: hhmm, text: () => null, phrases: d.talk ? TALKING : PHRASES[d.status] }}
        />
      )}
    </>
  );
}

// How they sent it on: a mark, in the words of who reads it.
function markOf(m: AskMessage, others: boolean): string | null {
  if (m.skipped) return others ? 'Pasó al equipo sin responder' : 'Lo enviaste al equipo sin responder';
  if (m.confirmed) return others ? 'Se confirmó lo acordado' : 'Confirmaste lo acordado';
  if (m.stopped) return others ? 'Se detuvo la respuesta' : 'Detuviste la respuesta';

  return null;
}

// To whom it goes, or, of a change asked live (#1467), where it was asked and what it left.
function noteOf(m: AskMessage): string | null {
  if (m.to === 'team') return 'al equipo';
  if (!m.live) return null;
  if (m.from === 'person') return `en el prototipo${m.live.on ? ` · ${m.live.on}` : ''}`;

  return m.live.version ? `prototipo v${m.live.version}` : null;
}

function Said({ m, asks, open }: { m: AskMessage; asks: boolean; open: (n: number) => void }) {
  if (m.from === 'ronin') {
    // The portal's button has another name here.
    const text = m.text.replace('«No me sirve»', '«Pasarlo al equipo»');

    return (
      <>
        <div className="md" dangerouslySetInnerHTML={{ __html: cleanMarkdown(text, { images: false }) }} />
        {m.similar && <Similar found={m.similar} asks={asks} open={open} />}
        {m.understood && <Agreed rows={summaryRows(m.understood)} />}
      </>
    );
  }

  return (
    <>
      {m.answers && (
        <dl className="mr-said">
          {m.answers.map((a) => (
            <div key={a.id}>
              <dt>{a.question}</dt>
              <dd className={a.unsure ? 'm' : ''}>{a.unsure ? 'sin responder' : a.answer}</dd>
            </div>
          ))}
        </dl>
      )}
      {m.text && <p className="mr-text">{m.text}</p>}
    </>
  );
}

// What came with it: a prototype's before and after in pairs, or the
// person's screenshots; a click opens them big.
function Images({ m }: { m: AskMessage }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!m.images.length) return null;

  const pairs = pairsOf(m);
  if (pairs) return <Pairs pairs={pairs} />;

  return (
    <div className="mr-shots">
      {m.images.map((src, i) => (
        <button key={src} type="button" aria-label={`Ampliar la captura ${i + 1}`} onClick={() => setOpen(i)}>
          <img src={src} alt={m.captions?.[i] ?? `Captura ${i + 1}`} loading="lazy" />
        </button>
      ))}
      {open !== null && <Zoom src={m.images[open]!} close={() => setOpen(null)} />}
    </div>
  );
}
