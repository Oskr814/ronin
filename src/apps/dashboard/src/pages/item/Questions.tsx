import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { commandsKey, itemCommands } from '@apps/dashboard/src/shell/state.js';
import { showCommand } from './Commands.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { type ItemDetail, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { itemParam, oneOr, type ItemPage } from './model.js';

// The questions ronin left for a person, under the head of the page, so on
// every tab, each with its suggested answers (the hidden block under it)
// and room for another:
// - its PR's, from its internal review (#194): auto-merge waits while
//   there's one. They go to ronin in one request, which applies them and
//   takes the questions out.
// - else its issue's (#661), a spike's in its body or the ones of the run
//   that stopped to ask: answering a blocked issue unblocks it with the
//   answers (Destrabar); one that isn't keeps them in ronin for its next
//   run. Never on GitHub. Once answered they aren't asked again.

type PrQuestion = NonNullable<ItemDetail['questions']>[number];
export interface Asking {
  on: 'pr' | 'issue';
  questions: PrQuestion[];
  // An issue's: ronin waits for them (it's blocked), and answering unblocks it.
  blocked: boolean;
}

// What was asked already answers a question when it quotes it (answersText).
const answered = (q: PrQuestion, said: string[]) => {
  const first = q.text.split('\n')[0]!.trim();
  return said.some((text) => text.includes(first) && text.includes('Respuesta:'));
};

// The questions the page asks: its PR's, when the page decides it (ronin's,
// open); else its issue's not answered yet, in a request or a comment.
export function questionsOf(v: ItemPage, commands: ItemCommand[] = []): Asking | null {
  const d = v.detail?.data;
  if (v.heads.length > 0 && d?.questions?.length) return { on: 'pr', questions: d.questions, blocked: false };
  // The questions of the run that stopped (#1189): kept in its block, not on the issue.
  const block = v.item.status === 'blocked' ? v.item.block?.questions : undefined;
  if (block?.length) return { on: 'issue', questions: block, blocked: Boolean(d?.actions?.some((a) => a.id === 'unblock')) };
  if (!d?.issue || !d.issueQuestions?.length) return null;
  const said = [
    ...commands.filter((c) => c.kind === 'unblock' || c.kind === 'issue-answers').map((c) => (typeof c.args.text === 'string' ? c.args.text : '')),
    ...d.issue.comments.map((c) => c.body),
  ];
  const open = d.issueQuestions.filter((q) => !answered(q, said));
  return open.length ? { on: 'issue', questions: open, blocked: Boolean(d.actions?.some((a) => a.id === 'unblock')) } : null;
}

// Answers just sent, per item, so the card says so until ronin takes the
// questions out. Kept while the person is elsewhere.
const SENT_SHOWN_MS = 30 * 60_000;
const sent = new Map<string, { at: number; url?: string }>();

// The comment: each answered question (its first line) with its answer.
export function answersText(questions: PrQuestion[], answers: Record<number, string>, on: 'pr' | 'issue' = 'pr'): string {
  const lines = questions.flatMap((q, i) => {
    const answer = answers[i]?.trim();
    return answer ? [`${i + 1}. ${q.text.split('\n')[0]}\n   Respuesta: ${answer}`] : [];
  });
  return lines.length ? `Respuestas a las preguntas ${on === 'pr' ? 'de la descripción' : 'del issue'}:\n\n${lines.join('\n')}` : '';
}

export function Questions({ v }: { v: ItemPage }) {
  const shell = useShell();
  const w = useWords()(v.item.repo);
  const { data: commands } = useQuery({ queryKey: commandsKey(v.item.id), queryFn: async () => itemCommands(v.item.id), enabled: false });
  const asking = questionsOf(v, commands ?? []);
  const questions = asking?.questions ?? [];
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [other, setOther] = useState<Record<number, boolean>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!asking) return null;
  const id = v.item.id;
  const done = sent.get(id);
  const text = answersText(questions, answers, asking.on);
  const answered = questions.filter((_, i) => answers[i]?.trim()).length;
  const pick = (i: number, answer: string, custom: boolean) => {
    setAnswers({ ...answers, [i]: answer });
    setOther({ ...other, [i]: custom });
  };
  const send = async () => {
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      const answer =
        asking.on === 'pr'
          ? client.api.items[':id'].decision.$post({ param: itemParam(id), json: { decision: 'answer', text } })
          : asking.blocked
            ? client.api.items[':id'].actions.$post({ param: itemParam(id), json: { action: 'unblock', text } })
            : client.api.items[':id'].answers.$post({ param: itemParam(id), json: { text } });
      const r = (await ok(answer)) as { url?: string; command?: ItemCommand };
      sent.set(id, { at: Date.now(), url: r.url });
      setAnswers({});
      setOther({});
      // Straight to ronin (#446): under the activity, not on GitHub.
      if (r.command) showCommand(id, r.command);
      shell.toast(
        asking.on === 'issue'
          ? asking.blocked
            ? 'Destrabaste el issue con tus respuestas: ronin lo retoma.'
            : 'Guardaste tus respuestas: las lee la próxima corrida de este issue.'
          : r.command
            ? 'Le mandaste las respuestas a ronin. Su respuesta queda en Corridas.'
            : 'Le mandaste las respuestas a ronin.',
        r.url,
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      setError(`No se pudo: ${(e as Error).message}`);
    } finally {
      setSending(false);
    }
  };
  return (
    <section className="pqs" aria-label="Preguntas">
      <h3>
        {oneOr(questions.length, 'Una pregunta para ti', `${questions.length} preguntas para ti`)}{' '}
        <span className="m">
          {asking.on === 'pr'
            ? 'ronin no lo mergea hasta que estén respondidas'
            : asking.blocked
              ? 'ronin sigue cuando las respondas'
              : `las lee ronin cuando trabaje en ${w.issue.the}`}
        </span>
      </h3>
      {done && Date.now() - done.at < SENT_SHOWN_MS && (
        <p className="pqs-sent">
          {asking.on === 'pr' ? 'Ya le mandaste respuestas: ronin las aplica y saca las preguntas.' : 'Ya respondiste: ronin las tiene.'}{' '}
          {done.url && (
            <a href={done.url} target="_blank" rel="noopener">
              Ver ↗
            </a>
          )}
        </p>
      )}
      <ol>
        {questions.map((q, i) => (
          <li key={i}>
            <Md text={q.text} repo={v.item.repo} />
            <div className="pqs-opts">
              {q.options.map((o) => (
                <button key={o} aria-pressed={!other[i] && answers[i] === o} onClick={() => pick(i, answers[i] === o && !other[i] ? '' : o, false)}>
                  {o}
                </button>
              ))}
              <button aria-pressed={Boolean(other[i])} onClick={() => pick(i, '', !other[i])}>
                {q.options.length ? 'Otra respuesta' : 'Responder'}
              </button>
            </div>
            {other[i] && <textarea rows={2} autoFocus placeholder="Tu respuesta" value={answers[i] ?? ''} onChange={(e) => pick(i, e.target.value, true)} />}
          </li>
        ))}
      </ol>
      {error && <p className="bad">{error}</p>}
      <footer>
        <span className="m">
          {asking.on === 'pr'
            ? 'Van a ronin, no a GitHub, y su respuesta queda aquí.'
            : `Quedan en ronin, no en GitHub${asking.blocked ? `, y destraban ${w.issue.the}` : ''}.`}
        </span>
        <button className="btn-s primary" disabled={!text || sending} onClick={() => void send()}>
          {sending ? 'Enviando…' : answered ? `Mandar ${oneOr(answered, 'la respuesta', `${answered} respuestas`)}` : 'Mandar a ronin'}
        </button>
      </footer>
    </section>
  );
}
