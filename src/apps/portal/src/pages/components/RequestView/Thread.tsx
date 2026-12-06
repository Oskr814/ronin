import { useState } from 'react';
import { Compare, pairsOf, type Pair } from '@ui/components/Compare.js';
import { MessageView, Thread as ChatThread } from '@ui/components/conversation/Thread.js';
import type { Detail, Me } from '@apps/portal/src/api.js';
import { AnswersView, Paragraphs, UnderstoodView } from '@apps/portal/src/components/Interview.js';
import { hhmm, initials, TEAM_NAME } from '@apps/portal/src/lib/text.js';

// A request's conversation, in the chat every conversation with ronin shares (#841).
export function Thread({ d, me, onZoom, onImage }: { d: Detail; me: Me; onZoom: (src: string) => void; onImage: () => void }) {
  // A prototype's before and after, compared at full size (#407).
  const [comparing, setComparing] = useState<{ pairs: Pair[]; start: number } | null>(null);
  const open = (m: Detail['messages'][number], src: string) => {
    const pairs = pairsOf(m);
    const start = pairs?.findIndex((p) => p.before?.src === src || p.after?.src === src) ?? -1;
    if (pairs && start >= 0) setComparing({ pairs, start });
    else onZoom(src);
  };
  return (
    <ChatThread label="Conversación del pedido">
      {comparing && <Compare pairs={comparing.pairs} start={comparing.start} close={() => setComparing(null)} />}
      <div className="sys">
        {d.appName} · {hhmm(d.createdAt)}
      </div>
      {d.messages.map((m) => {
        const ronin = m.from === 'ronin';
        const team = m.from === 'team';
        // A prototype's images come with their captions ("Antes: …", "Después: …").
        const images = !m.images.length ? null : m.captions ? (
          <div className="shots">
            {m.images.map((src, i) => (
              <figure key={src} className="shot">
                <button className="att" onClick={() => open(m, src)}>
                  <img src={src} alt={m.captions![i] ?? `Imagen ${i + 1}`} onLoad={onImage} />
                </button>
                <figcaption>{m.captions![i] ?? ''}</figcaption>
              </figure>
            ))}
          </div>
        ) : (
          <div className="atts">
            {m.images.map((src, i) => (
              <button key={src} className="att" onClick={() => onZoom(src)}>
                <img src={src} alt={`Imagen ${i + 1}`} loading="lazy" onLoad={onImage} />
              </button>
            ))}
          </div>
        );
        return (
          <MessageView
            key={m.id}
            parts={{
              avatar: () =>
                ronin ? (
                  <div className="seal" aria-hidden="true">
                    浪人
                  </div>
                ) : team ? (
                  <div className="av team" aria-hidden="true">
                    ED
                  </div>
                ) : (
                  <div className="av" aria-hidden="true">
                    {initials(me.name)}
                  </div>
                ),
              when: hhmm,
              note: () => (m.to === 'team' ? 'al equipo' : null),
              text: () => (
                <>
                  {m.answers ? (
                    <AnswersView m={m} />
                  ) : m.skipped ? (
                    <p className="ack">Lo envié sin responder las preguntas.</p>
                  ) : m.confirmed ? (
                    <p className="ack">✓ Está bien, envíalo al equipo.</p>
                  ) : m.text ? (
                    <Paragraphs text={m.text} />
                  ) : null}
                  {m.understood && <UnderstoodView u={m.understood} />}
                  {images}
                </>
              ),
              working: () => null,
            }}
            m={{ id: String(m.id), author: ronin ? 'ronin' : team ? TEAM_NAME : me.name, fromAgent: ronin, team, at: m.at, text: m.text, status: 'done' }}
          />
        );
      })}
    </ChatThread>
  );
}
