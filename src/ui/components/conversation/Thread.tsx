import type { ReactNode, Ref } from 'react';
import { fileSize, type Message } from './types.js';
import { Working } from './Working.js';

// A conversation with ronin (#841), in the style of a web agent (#964):
// ronin's answers without bubble or avatar, as text, with their steps
// folded under them; a person's message in a bubble on the right; someone
// of the team writing to the person who asked, in a bubble on the left with
// their name. The page's CSS styles .chat.

// What each conversation draws its own way.
export interface ThreadParts {
  when: (at: string) => string;
  // What the message says: the text, as the page renders it, or what the
  // conversation puts there instead (the interview's answers). Null: the
  // chat says it has no text.
  text: (m: Message) => ReactNode | null;
  // ronin answering: its text as it comes and the step going on. Without
  // it, the step going on and its time.
  working?: (m: Message) => ReactNode;
  // After when, in words: a person's message not answered yet («en cola»),
  // or who it went to («al equipo»).
  note?: (m: Message) => string | null;
  // Under the message: what it changed, the suggested answers, a card.
  below?: (m: Message) => ReactNode;
  // Above a person's bubble: what the message points at (the chat's comments and lines).
  above?: (m: Message) => ReactNode;
}

// The conversation's messages, and whatever goes between them (a prototype, a mark).
export function Thread({ label, children, ref }: { label: string; children: ReactNode; ref?: Ref<HTMLDivElement> }) {
  return (
    <div className="chat" aria-label={label} ref={ref}>
      {children}
    </div>
  );
}

export function MessageView({ m, parts }: { m: Message; parts: ThreadParts }) {
  if (m.status === 'notice') return <div className="chat-mark note">{m.text}</div>;

  const ronin = m.fromAgent && !m.team;
  const mine = !m.fromAgent && !m.team;
  const note = m.note ?? parts.note?.(m) ?? null;
  const said = m.status === 'working' ? (parts.working?.(m) ?? <Working steps={m.steps ?? []} since={m.at} />) : (parts.text(m) ?? <Empty m={m} />);
  // Who and when: a person's under their bubble, the team's above it; ronin's answer says neither.
  const who = !ronin && (
    <div className="who">
      <b>{m.author}</b> <span>{parts.when(m.at)}</span>
      {note && <span> · {note}</span>}
    </div>
  );

  return (
    <div className={`msg${ronin ? ' ai' : ''}${mine ? ' mine' : ''}${m.team ? ' team' : ''}${m.status === 'failed' ? ' failed' : ''}`} data-n={m.id}>
      <div className="body">
        {m.team && who}
        {!ronin && parts.above?.(m)}
        <div className="bubble">{said}</div>
        {ronin && m.status !== 'working' && <Steps steps={m.steps ?? []} said={m.said} />}
        {ronin && note && <div className="who">{note}</div>}
        {m.files && m.files.length > 0 && <Files files={m.files} />}
        {mine && who}
        {parts.below?.(m)}
      </div>
    </div>
  );
}

function Empty({ m }: { m: Message }) {
  return <span className="m">{m.fromAgent ? 'La respuesta se cortó antes de terminar.' : '(sin texto)'}</span>;
}

// What ronin did to answer, folded: «3 pasos», and the list when opened,
// with what it said between them first (#1219).
export function Steps({ steps, said }: { steps: string[]; said?: string | undefined }) {
  if (!steps.length && !said) return null;

  return (
    <details className="cv-steps">
      <summary>{steps.length === 1 ? '1 paso' : `${steps.length} pasos`}</summary>
      <ul>
        {said && <li className="said">{said}</li>}
        {steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ul>
    </details>
  );
}

function Files({ files }: { files: NonNullable<Message['files']> }) {
  return (
    <div className="att in">
      {files.map((f, i) =>
        f.href ? (
          <a key={i} className="att-f" href={f.href} target="_blank" rel="noopener">
            <span className="n">{f.name}</span>
            {f.size !== undefined && <span className="z">{fileSize(f.size)}</span>}
          </a>
        ) : (
          <span key={i} className="att-f">
            <span className="n">{f.name}</span>
            {f.size !== undefined && <span className="z">{fileSize(f.size)}</span>}
          </span>
        ),
      )}
    </div>
  );
}
