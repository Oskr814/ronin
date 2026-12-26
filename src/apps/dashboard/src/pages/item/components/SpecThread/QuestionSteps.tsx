import { useEffect, useState } from 'react';
import { QuestionSteps as Steps } from '@ui/components/conversation/QuestionSteps.js';
import { type SnapshotItem, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { SpecMessage, SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { answerText, ASK_ID, keepPicked, pickedOf } from './openQuestions.js';
import { Later } from './Later.js';
import { send } from './send.js';

// The spec's questions as steps (#1219), sent as one message, a line per
// question; what was picked is kept while the person goes elsewhere.
export function QuestionSteps({ m, item, session, onLater }: { m: SpecMessage; item: SnapshotItem; session: SpecSession; onLater: () => void }) {
  const me = useSession();
  const shell = useShell();
  const key = `${session.id}:${m.n}`;
  const asks = m.questions;
  const [picked, setPicked] = useState(() => pickedOf(key));
  useEffect(() => keepPicked(key, picked), [key, picked]);

  const submit = async () => {
    if (await send(item, session, me.me, answerText(asks, picked), [], shell.toast)) keepPicked(key, {});
  };

  return (
    <Steps
      id={ASK_ID}
      asks={asks}
      picked={Object.fromEntries(Object.entries(picked).map(([i, text]) => [i, [text]]))}
      onPicked={(next) => setPicked(Object.fromEntries(Object.entries(next).map(([i, texts]) => [i, texts[0]!])))}
      onSend={() => void submit()}
      above={<Later n={m.later} onLater={onLater} />}
      left="Lo que quede sin responder se vuelve a preguntar."
    />
  );
}
