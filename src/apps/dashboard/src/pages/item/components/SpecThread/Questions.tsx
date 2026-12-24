import { type SnapshotItem, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { SpecMessage, SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { ASK_ID } from './openQuestions.js';
import { Later } from './Later.js';
import { QuestionSteps } from './QuestionSteps.js';
import { send } from './send.js';

// ronin's questions in its answer (#1219), inside the message and without a
// card: «Te toca responder» above them while they're open. One question,
// with its suggested answers as buttons: one sends it. Several, as steps,
// one in sight, answered at once. Once answered, plain text.
export function Questions({
  m,
  item,
  session,
  open,
  onLater,
}: {
  m: SpecMessage;
  item: SnapshotItem;
  session: SpecSession;
  open: boolean;
  onLater: () => void;
}) {
  const me = useSession();
  const shell = useShell();
  const asks = m.questions;
  if (!asks.length) return null;
  if (!open || !me.can(item.repo, 'acciones'))
    return (
      <div className="ask done">
        {asks.map((q, i) => (
          <p key={i} className="q">
            {q.text}
          </p>
        ))}
      </div>
    );
  if (asks.length > 1) return <QuestionSteps m={m} item={item} session={session} onLater={onLater} />;

  const q = asks[0]!;
  return (
    <div className="ask" id={ASK_ID}>
      <p className="lbl">Te toca responder</p>
      <p className="q">{q.text}</p>
      {q.why && <p className="ask-why">{q.why}</p>}
      <div className="spec-chips" aria-label="Respuestas sugeridas">
        {q.options.map((o, i) => (
          <button key={i} className="btn-s" onClick={() => void send(item, session, me.me, o.text, [], shell.toast)}>
            {o.text}
            {o.recommended && <span className="rec"> · recomendada</span>}
          </button>
        ))}
      </div>
      <Later n={m.later} onLater={onLater} />
    </div>
  );
}
