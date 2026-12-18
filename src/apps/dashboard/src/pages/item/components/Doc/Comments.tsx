import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { Event, PersonNode, RequestEvent, When } from '@apps/dashboard/src/pages/item/Timeline.js';
import { useShellVersion } from '@apps/dashboard/src/shell/hooks.js';
import { pendingOn, type PendingWrite } from '@apps/dashboard/src/shell/pending.js';
import type { Doc } from '@apps/dashboard/src/pages/item/model.js';
import { inChat, litRef, refKey, type ChatRef } from '@apps/dashboard/src/lib/chat/refs.js';
import { canDo } from '@apps/dashboard/src/shell/state.js';
import { AddToChat } from '@apps/dashboard/src/shell/context/AddToChat.js';
import { Clipped } from './Clipped.js';
import { conversation, type Entry } from './model.js';
import { ThreadEntry } from './ThreadEntry.js';
import type { Asked } from './useAsked.js';

function entryKey(e: Entry): string {
  if (e.kind === 'command') return `cmd:${e.cmd.id}`;
  if (e.kind === 'comment') return `c:${e.c.url}`;
  if (e.kind === 'review') return `r:${e.r.author}:${e.r.submittedAt}:${e.r.state}`;
  return `t:${e.t.url}`;
}

const REVIEW_SAID: Record<string, string> = {
  APPROVED: 'aprobó',
  CHANGES_REQUESTED: 'pidió cambios',
  DISMISSED: 'dejó una review descartada',
  COMMENTED: 'dejó una review',
};

function EntryView({ e, doc, repo, item, asked }: { e: Entry; doc: Doc; repo: string; item?: string; asked?: Asked }) {
  if (e.kind === 'command') {
    const run = e.cmd.runId ? (asked?.runIds ?? []).indexOf(e.cmd.runId) : -1;
    return <RequestEvent c={e.cmd} repo={repo} item={item ?? ''} run={run} repeats={asked?.repeats.get(e.cmd.id)} />;
  }
  if (e.kind === 'comment') {
    const ref = chatable(doc, item, e.c.id) ? generalRef('comment', e.c.id, e.c.author, e.c.body, e.c.url) : null;

    return (
      <Event
        className={`comment${marked(item, ref)}`}
        node={<PersonNode login={e.c.author} />}
        line={
          <>
            <b>{e.c.author || 'alguien'}</b> comentó
            <When at={e.c.createdAt} url={e.c.url} />
            {ref && item && <AddToChat item={item} chatRef={ref} />}
          </>
        }
      >
        <div className="ev-box">
          <Clipped id={`c:${e.c.url}`} text={e.c.body} repo={repo} />
        </div>
      </Event>
    );
  }
  if (e.kind === 'review') {
    const ref = e.r.body && chatable(doc, item, e.r.id) ? generalRef('review', e.r.id, e.r.author, e.r.body) : null;

    return (
      <Event
        className={`review${marked(item, ref)}`}
        node={<PersonNode login={e.r.author} />}
        line={
          <>
            <b>{e.r.author || 'alguien'}</b> {REVIEW_SAID[e.r.state] ?? REVIEW_SAID.COMMENTED}
            <When at={e.r.submittedAt} url={doc.url} />
            {e.r.state === 'CHANGES_REQUESTED' && <span className="ev-state crit">cambios pedidos</span>}
            {ref && item && <AddToChat item={item} chatRef={ref} />}
          </>
        }
      >
        {e.r.body ? (
          <div className="ev-box">
            <Clipped id={`r:${e.r.author}:${e.r.submittedAt}`} text={e.r.body} repo={repo} />
          </div>
        ) : null}
      </Event>
    );
  }
  return <ThreadEntry t={e.t} repo={repo} />;
}

// A PR's general comment or review text, for the chat (#1080): one it can answer.
const chatable = (doc: Doc, item: string | undefined, id: string | undefined): id is string =>
  Boolean(item && id && doc.headRefName !== undefined && canDo(item.split('#')[0] ?? '', 'acciones'));

function generalRef(source: 'comment' | 'review', id: string, author: string, body: string, url?: string): ChatRef {
  return { kind: 'comment', source, id, author, ...(url ? { url } : {}), said: [{ author, body }] };
}

// Added to the chat: marked; its chip hovered: lit.
function marked(item: string | undefined, ref: ChatRef | null): string {
  if (!item || !ref) return '';

  const key = refKey(ref);

  return `${inChat(item, key) ? ' inctx' : ''}${litRef() === key ? ' flash' : ''}`;
}

// `asked`: what was asked of ronin on it, among the comments (#659); `item`
// opens a request's transcript or the item's history.
export function Comments({ doc, repo, asked, item }: { doc: Doc; ronin?: string; repo: string; asked?: Asked; item?: string }) {
  useShellVersion();
  const pending = pendingOn(repo, doc.number, doc.comments);
  return (
    <div className="comments timeline">
      {pending.map((w) => (
        <PendingEntry key={w.id} w={w} repo={repo} />
      ))}
      {conversation(doc, asked?.commands).map((e) => (
        <EntryView key={entryKey(e)} e={e} doc={doc} repo={repo} item={item} asked={asked} />
      ))}
    </div>
  );
}

// Something just written here that GitHub hasn't brought back yet (#368):
// on top of the conversation, said to be on its way until it's there.
function PendingEntry({ w, repo }: { w: PendingWrite; repo: string }) {
  return (
    <Event
      className="pending"
      node={<PersonNode login={w.author} />}
      line={
        <>
          <b>{w.author}</b> comentó
          {w.url && <When at={w.at} url={w.url} />}
          <span className="ev-state">{w.state === 'sent' ? 'publicado' : 'enviando…'}</span>
        </>
      }
    >
      <div className="ev-box">{w.body ? <Md text={w.body} repo={repo} /> : <p>{w.note}</p>}</div>
    </Event>
  );
}
