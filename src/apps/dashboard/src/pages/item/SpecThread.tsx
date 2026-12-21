import { Fragment, useState, type ReactNode } from 'react';
import { type SnapshotItem, useSession, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { answering, showEarlier, type SpecConversation, type SpecPrototype, type SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { evidenceSrc } from '@apps/dashboard/src/lib/md.js';
import { ago, useNow } from '@ui/time.js';
import type { Pair } from '@ui/components/Compare.js';
import { Pairs } from '@apps/dashboard/src/pages/requests/components/Pairs.js';
import { Card } from '@ui/components/conversation/Card.js';
import { Ask } from './components/SpecThread/Ask.js';
import { Composer } from './components/SpecThread/Composer.js';
import { Message } from './components/SpecThread/Message.js';
import { lastAnswer, status } from './components/SpecThread/model.js';
import { openQuestions } from './components/SpecThread/questions.js';
import { PrototypePage } from './components/SpecThread/PrototypePage.js';
import { isPinned } from './components/SpecThread/Pins.js';

// A spec's conversation (#772), in the issue's conversation in the right
// column (#1086): the column draws it among the issue's messages, in the
// conversation every talk with ronin shares (#964). ronin's answers as text,
// the team's messages in bubbles on the right; the answers ronin suggests as
// buttons and the sections of the spec it changed under each answer; one
// indicator while it reads or answers, and its text as it comes. While it
// goes on, the column's box writes to it, with attachments, also while ronin
// answers (#931). It goes on until the spec's pull request is merged, or
// someone stops it; then it stays where it was, and the box is the chat's.

export type SpecShown = SpecConversation & { session: SpecSession };

// What goes among the spec's messages, by when: a prototype, a change asked live to one, the chat's.
interface Inserted {
  at: string;
  node: ReactNode;
}

export const specGoesOn = (spec: SpecShown | null): spec is SpecShown => spec !== null && spec.session.status !== 'closed';

export function SpecMessages({
  item,
  spec,
  among = [],
  below,
  beforeEarlier,
}: {
  item: SnapshotItem;
  spec: SpecShown;
  // What was written in the issue's chat while the spec went on, by when.
  among?: Inserted[];
  // What goes after a message: the chat's cards ronin asked for in that answer (#1086).
  below?: (n: number) => ReactNode;
  // Before the earlier ones come in above: where the column keeps what was being read (#1121).
  beforeEarlier?: () => void;
}) {
  const w = useWords()(item.repo);
  const [loading, setLoading] = useState(false);
  const { session, messages } = spec;
  const inserted: Inserted[] = [
    // One with a version is pinned above the chat (Pins.tsx): among the messages, only while it's made or if it didn't come out.
    ...(spec.prototypes ?? []).filter((p) => !isPinned(p)).map((p) => ({ at: p.createdAt, node: <PrototypeCard key={`p${p.n}`} p={p} session={session} /> })),
    ...(spec.asks ?? []).map((m) => ({ at: m.at, node: <Ask key={m.id} m={m} item={item.id} repo={item.repo} /> })),
    ...among,
  ].sort((a, b) => a.at.localeCompare(b.at));
  // What goes between message `i` and the one before it; with none left, after the last.
  const before = (i: number) =>
    inserted.filter((x) => (i >= messages.length || x.at <= messages[i]!.createdAt) && (i === 0 || x.at > messages[i - 1]!.createdAt)).map((x) => x.node);
  const earlier = async () => {
    beforeEarlier?.();
    setLoading(true);
    await showEarlier(item.id).finally(() => setLoading(false));
  };

  return (
    <>
      <div className="chat-mark spec-mark">
        <span>
          <b>{session.requestedBy}</b> pidió un spec{session.appName ? ` · aplicación ${session.appName}` : ''} · {when(session.startedAt)}
        </span>
        <span className="c">{status(session, messages, w.change.ref)}</span>
      </div>
      {spec.earlier > 0 && (
        <button type="button" className="spec-earlier" disabled={loading} onClick={() => void earlier()}>
          {loading ? 'Cargando…' : spec.earlier === 1 ? 'Ver el mensaje anterior del spec' : `Ver ${spec.earlier} mensajes anteriores del spec`}
        </button>
      )}
      {messages.map((m, i) => (
        <Fragment key={`s${m.n}`}>
          {before(i)}
          <Message m={m} session={session} item={item} last={i === lastAnswer(messages)} />
          {below?.(m.n)}
        </Fragment>
      ))}
      {before(messages.length)}
      <End session={session} />
    </>
  );
}

// The box while the spec goes on: its own, which writes to it.
export function SpecComposer({ item, spec }: { item: SnapshotItem; spec: SpecShown }) {
  const { session, messages } = spec;

  return (
    <Composer
      item={item}
      session={session}
      answering={answering(messages)}
      working={messages.some((m) => m.author === 'ronin' && m.status === 'working')}
      held={session.prState === 'requested' || session.prState === 'opening'}
      questions={openQuestions(messages, lastAnswer(messages))}
    />
  );
}

// A prototype asked for in the conversation: its page in HTML (#931), or,
// one made on the app before (#801), its pairs to compare and its draft
// change, or why it didn't come out.
function PrototypeCard({ p, session }: { p: SpecPrototype; session: SpecSession }) {
  const now = useNow();
  // One made on the app (#801) is done with its pairs; the rest, a page or on its way to being one.
  if (p.version > 0 || p.status !== 'done') {
    return (
      <Card
        className={`spec-proto ${p.status}`}
        data-prototype={p.n}
        title={`Prototipo ${p.n}`}
        sub={
          <>
            {p.version > 0 && <span>· v{p.version}</span>}
            <span>
              · lo pidió {p.requestedBy} · {ago(p.createdAt, now)}
            </span>
          </>
        }
      >
        <PrototypePage p={p} session={session} />
      </Card>
    );
  }

  return <AppPrototypeCard p={p} session={session} />;
}

// One made on the app (#801), before #931: its pairs and its draft change.
function AppPrototypeCard({ p, session }: { p: SpecPrototype; session: SpecSession }) {
  const me = useSession();
  const now = useNow();
  const src = (url: string) => evidenceSrc(me.repos, url) ?? url;
  const before = p.shots.filter((s) => s.kind === 'antes');
  const after = p.shots.filter((s) => s.kind === 'despues');
  const pairs: Pair[] = Array.from({ length: Math.max(before.length, after.length) }, (_, i) => ({
    ...(before[i] ? { before: { src: src(before[i]!.url), caption: before[i]!.note ?? '' } } : {}),
    ...(after[i] ? { after: { src: src(after[i]!.url), caption: after[i]!.note ?? '' } } : {}),
  }));

  return (
    <Card
      className={`spec-proto ${p.status}`}
      data-prototype={p.n}
      title={`Prototipo ${p.n}`}
      sub={
        <>
          {p.fromN !== null && <span>· ajusta el {p.fromN}</span>}
          <span>
            · lo pidió {p.requestedBy} · {ago(p.createdAt, now)}
          </span>
        </>
      }
    >
      {p.message && <Md text={p.message} repo={session.repo} />}
      {pairs.length > 0 && <Pairs pairs={pairs} />}
      {p.patchUrl && (
        <a className="link" href={`/api/spec/${encodeURIComponent(session.id)}/prototypes/${p.n}/patch`} target="_blank" rel="noopener">
          Ver el cambio en borrador ↗
        </a>
      )}
    </Card>
  );
}

function End({ session }: { session: SpecSession }) {
  if (session.status !== 'closed') return null;
  const text =
    session.outcome === 'merged'
      ? 'El spec se aprobó y se mergeó: ronin sigue con sus partes en este issue, y la conversación sigue aquí.'
      : session.outcome === 'failed'
        ? `El spec no se pudo seguir${session.error ? `: ${session.error}` : ''}.`
        : `${session.stoppedBy ?? 'Alguien'} detuvo el spec ${when(session.endedAt ?? session.activeAt)}: el borrador se borró y la conversación sigue aquí.`;

  return <div className="spec-closed">{text}</div>;
}
