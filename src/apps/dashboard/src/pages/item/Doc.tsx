import { useEffect, useReducer, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { commandsKey, itemCommands, runsQuery } from '@apps/dashboard/src/shell/state.js';
import { familyOf, latestOfEach } from './Commands.js';
import { Event, Icon, PersonNode, RequestEvent, When } from './Timeline.js';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { type ItemDetail, reread, type SnapshotItem, useSession, useShell, useShellVersion, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { addPending, dropPending, pendingOn, sentPending, type PendingWrite } from '@apps/dashboard/src/shell/pending.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { Avatar, checksChip, Chips, itemParam, sameLogin, type Doc } from './model.js';
import { clickTimer } from '@apps/dashboard/src/lib/click-timing.js';
import { SpecThread } from './SpecThread.js';

// An issue or a PR as its tab shows it (#85): its body, where a PR stands,
// and its conversation as GitHub shows it. A portal request's Issue tab
// shows them too.

type Comment = Doc['comments'][number];
type Review = NonNullable<Doc['reviews']>[number];
type Thread = NonNullable<Doc['threads']>[number];
type Entry =
  | { kind: 'comment'; at: string; c: Comment }
  | { kind: 'review'; at: string; r: Review }
  | { kind: 'thread'; at: string; t: Thread }
  | { kind: 'command'; at: string; cmd: ItemCommand };

// The conversation, newest first (#659): general comments, a PR's reviews
// (those that say something), its review threads, each thread where its
// first comment falls, and what was asked of ronin from the tablero, read
// from ronin's own database (the commands), never written on GitHub.
export function conversation(doc: Doc, commands: ItemCommand[] = []): Entry[] {
  return [
    ...doc.comments.map((c): Entry => ({ kind: 'comment', at: c.createdAt, c })),
    ...(doc.reviews ?? []).map((r): Entry => ({ kind: 'review', at: r.submittedAt, r })),
    ...(doc.threads ?? []).map((t): Entry => ({ kind: 'thread', at: t.comments[0].createdAt, t })),
    ...commands.map((cmd): Entry => ({ kind: 'command', at: cmd.createdAt, cmd })),
  ].sort((a, b) => b.at.localeCompare(a.at));
}

// What was asked of ronin on this issue or PR: an item's commands are its
// issue's and its PR's (the API reads both), each in its own tab. A work of
// another tracker has no number of its own: its tab takes all but its PR's.
// The same thing asked again is one entry, its latest: a preview asked,
// taken down and asked again is one (latestOfEach); Historial keeps them
// all. What came with words (an adjustment) is each in its place (#703).
export interface Asked {
  commands: ItemCommand[];
  runIds: string[];
  // Per command shown, how many times its kind was asked, when more than once.
  repeats: Map<string, string>;
}
export function useAsked(id: string, number: number | null, pr?: number): Asked {
  const { data } = useQuery({ queryKey: commandsKey(id), queryFn: async () => itemCommands(id), enabled: false });
  const { data: runs } = useQuery({ ...runsQuery(id), enabled: false });
  const all = (data ?? []).filter((c) => (number === null ? c.number !== pr : c.number === number));
  const commands = latestOfEach(all);
  const repeats = new Map<string, string>();
  for (const c of commands) {
    const same = all.filter((x) => familyOf(x) === familyOf(c));
    if (same.length > 1) repeats.set(c.id, repeated(same));
  }
  return { commands, runIds: (runs ?? []).map((r) => r.runId), repeats };
}

// «Pedida 3 veces y bajada 2»: what a kind asked again adds up to.
const times = (n: number) => (n === 1 ? 'una vez' : `${n} veces`);
function repeated(same: ItemCommand[]): string {
  const count = (...kinds: string[]) => same.filter((c) => kinds.includes(c.kind)).length;
  const kind = same[0]!.kind;
  if (kind.startsWith('preview')) {
    const [up, down] = [count('preview', 'preview-update'), count('preview-stop')];
    return [up && `Pedida ${times(up)}`, down && `${up ? 'bajada' : 'Bajada'} ${times(down)}`].filter(Boolean).join(' y ');
  }
  if (kind.startsWith('auto-merge')) {
    const [on, off] = [count('auto-merge-on'), count('auto-merge-off')];
    return [on && `Activado ${times(on)}`, off && `${on ? 'sacado' : 'Sacado'} ${times(off)}`].filter(Boolean).join(' y ');
  }
  return `Pedido ${times(same.length)}`;
}

// Past this, a body is shown cut, with "Ver todo" (ronin's external review summary runs long).
const CLIP_CHARS = 1800;

// What's opened (a resolved thread, a long review), or closed (an open
// thread), stays so while the person is elsewhere.
const expanded = new Set<string>();
export function useExpanded(): [Set<string>, (key: string, on: boolean) => void] {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  return [
    expanded,
    (key, on) => {
      if (on) expanded.add(key);
      else expanded.delete(key);
      redraw();
    },
  ];
}

function Clipped({ id, text, repo }: { id: string; text: string; repo: string }) {
  const [open, set] = useExpanded();
  if (text.length <= CLIP_CHARS) return <Md text={text} repo={repo} />;
  return (
    <>
      <Md text={text} repo={repo} className={`md${open.has(id) ? '' : ' clip'}`} />
      <button className="link more" onClick={() => set(id, !open.has(id))}>
        {open.has(id) ? 'Ver menos' : 'Ver todo'}
      </button>
    </>
  );
}

// A review thread: resolved ones start folded, like on GitHub.
function ThreadEntry({ t, repo }: { t: Thread; repo: string }) {
  const [toggled, set] = useExpanded();
  const key = `t:${t.url}`;
  const open = t.isResolved ? toggled.has(key) : !toggled.has(key);
  // The end of the path is what tells files apart: the last two parts, the whole one on hover.
  const parts = (t.path ?? 'archivo').split('/');
  const where = `${parts.length > 2 ? '…/' : ''}${parts.slice(-2).join('/')}${t.line ? `:${t.line}` : ''}`;
  const first = t.comments[0]!;
  return (
    <Event
      className="thread"
      node={<Icon name="thread" />}
      line={
        <>
          <b>{first.author || 'alguien'}</b> comentó en{' '}
          <span className="ev-path" title={t.path ?? ''}>
            {where}
          </span>
          <When at={first.createdAt} url={first.url} />
          {t.isResolved && <span className="ev-state">resuelto</span>}
          {t.isOutdated && <span className="ev-state">desactualizado</span>}
        </>
      }
    >
      <details
        className="ev-box"
        open={open}
        onToggle={(e) => {
          const now = e.currentTarget.open;
          if (now !== open) set(key, now === t.isResolved);
        }}
      >
        <summary>
          {t.comments.length} {t.comments.length === 1 ? 'comentario' : 'comentarios'}
        </summary>
        {t.comments.map((c, i) => (
          <div key={c.url || i} className="tc">
            <div className="tc-head">
              <b>{c.author || 'alguien'}</b>
              <When at={c.createdAt} url={c.url} />
            </div>
            <Md text={c.body} repo={repo} />
          </div>
        ))}
      </details>
    </Event>
  );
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
  if (e.kind === 'comment')
    return (
      <Event
        className="comment"
        node={<PersonNode login={e.c.author} />}
        line={
          <>
            <b>{e.c.author || 'alguien'}</b> comentó
            <When at={e.c.createdAt} url={e.c.url} />
          </>
        }
      >
        <div className="ev-box">
          <Clipped id={`c:${e.c.url}`} text={e.c.body} repo={repo} />
        </div>
      </Event>
    );
  if (e.kind === 'review')
    return (
      <Event
        className="review"
        node={<PersonNode login={e.r.author} />}
        line={
          <>
            <b>{e.r.author || 'alguien'}</b> {REVIEW_SAID[e.r.state] ?? REVIEW_SAID.COMMENTED}
            <When at={e.r.submittedAt} url={doc.url} />
            {e.r.state === 'CHANGES_REQUESTED' && <span className="ev-state crit">cambios pedidos</span>}
          </>
        }
      >
        {e.r.body.trim() ? (
          <div className="ev-box">
            <Clipped id={`r:${e.r.author}:${e.r.submittedAt}`} text={e.r.body} repo={repo} />
          </div>
        ) : null}
      </Event>
    );
  return <ThreadEntry t={e.t} repo={repo} />;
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
        <EntryView key={e.kind === 'command' ? `cmd:${e.cmd.id}` : `${e.kind}:${e.at}`} e={e} doc={doc} repo={repo} item={item} asked={asked} />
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

// The sections every PR ronin opens has (#195, PR_BODY_SECTIONS in
// platform/agents/prompts.ts), each under its heading, plus the questions its
// internal review left for a person (#194); what it decided on its own and
// what it asks stand out, they're what most needs a look. A body without
// them (an older PR) shows as it is.
const PR_SECTIONS = ['Qué se pidió', 'Qué cambió', 'Cómo se verificó', 'Decisiones propias', 'Preguntas', 'Fuera de alcance'];
const STANDS_OUT = new Set(['Decisiones propias', 'Preguntas']);
function PrBody({ body, repo }: { body: string; repo: string }) {
  const parts = body.split(/^##[ \t]+(.+?)[ \t]*$/m);
  if (!parts.some((part, i) => i % 2 === 1 && PR_SECTIONS.includes(part))) return <Body body={body} repo={repo} />;
  const sections = [];
  for (let i = 1; i < parts.length; i += 2)
    sections.push(
      <section key={i} className={`psec${STANDS_OUT.has(parts[i]) ? ' decis' : ''}`}>
        <h3>{parts[i]}</h3>
        <Md text={parts[i + 1].trim()} repo={repo} />
      </section>,
    );
  return (
    <>
      {parts[0].trim() ? <Md text={parts[0].trim()} repo={repo} className="md pre" /> : null}
      {sections}
    </>
  );
}

export const Body = ({ body, repo }: { body: string; repo: string }) =>
  body.trim() ? (
    <Md text={body} repo={repo} />
  ) : (
    <div className="md">
      <p className="m">Sin descripción.</p>
    </div>
  );

// Where a PR stands, on its tab (an issue's PR included): open or how it
// ended, its review and who approved it or asked for changes, auto-merge,
// checks and conflicts — what was only on GitHub.
function PrState({ item, doc }: { item: SnapshotItem; doc: Doc }) {
  if (doc.state === 'MERGED')
    return (
      <div className="prstate">
        <span className="chip ok">mergeado</span>
      </div>
    );
  if (doc.state === 'CLOSED')
    return (
      <div className="prstate">
        <span className="chip idle">cerrado sin mergear</span>
      </div>
    );
  // The sidebar's read of the PR: its checks, and a review just sent.
  const live = item.pr?.number === doc.number ? item.pr : null;
  const decision = live?.reviewDecision || doc.reviewDecision;
  const by = (state: string) => (doc.decisions ?? []).filter((x) => x.state === state).map((x) => x.author);
  const approved = by('APPROVED');
  const changes = by('CHANGES_REQUESTED');
  const chips: Array<[string, string]> = [doc.isDraft ? ['idle', 'draft'] : ['run', 'abierto']];
  if (decision === 'CHANGES_REQUESTED') chips.push(['warn', changes.length ? `cambios pedidos por ${changes.join(', ')}` : 'cambios pedidos']);
  else if (decision === 'APPROVED') chips.push(['ok', approved.length ? `aprobado por ${approved.join(', ')}` : 'aprobado']);
  else if (approved.length) chips.push(['warn', `aprobado por ${approved.join(', ')}${decision === 'REVIEW_REQUIRED' ? ', faltan aprobaciones' : ''}`]);
  else chips.push(['plain', decision === 'REVIEW_REQUIRED' ? 'falta la aprobación' : 'sin aprobar']);
  chips.push(doc.labels.includes('ronin:auto-merge') ? ['ok', 'auto-merge activo'] : ['plain', 'sin auto-merge']);
  const checks = checksChip(live?.checks);
  if (checks) chips.push(checks);
  if (doc.mergeable === 'CONFLICTING') chips.push(['crit', `conflictos con ${doc.baseRefName}`]);
  return (
    <div className="prstate">
      <Chips chips={chips} />
    </div>
  );
}

// What's being written under each conversation, per item and tab: kept
// while the person is elsewhere, as GitHub keeps it.
const drafts = new Map<string, string>();

// The box under the conversation (c goes to it), as GitHub has it at the
// end of an issue or a PR: the comment goes out as the person, the same one
// they'd leave there, and ronin reads it as such: with the rest of the
// conversation when it works on it, as a request when it's mentioned.
function Composer({ item, tab, number }: { item: SnapshotItem; tab: 'issue' | 'pr'; number: number }) {
  const shell = useShell();
  const session = useSession();
  const w = useWords()(item.repo);
  const key = `${item.id}:${tab}`;
  const [text, setText] = useState(drafts.get(key) ?? '');
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(drafts.get(key) ?? ''), [key]);
  // Optimistic (#368): the comment is in the conversation at once, as
  // being sent, and the box is free for the next one. If GitHub doesn't take
  // it, it leaves the conversation and its text comes back to the box.
  const send = async () => {
    const said = text.trim();
    if (!said) return area.current?.focus();
    const shown = clickTimer('comentar');
    const pending = addPending({ repo: item.repo, number, author: session.me, body: said });
    drafts.delete(key);
    setText('');
    try {
      // A refusal makes the client's type of the answer {}: it's written here.
      const { url } = (await ok(client.api.items[':id'].comment.$post({ param: itemParam(item.id), json: { on: tab, text: said } }))) as { url?: string };
      sentPending(pending, url);
      shell.toast(`Listo: comentaste en ${(tab === 'pr' ? w.change : w.issue).ref(number)}.`, url);
      shown(reread(item.id));
    } catch (e) {
      dropPending(pending);
      // Back to the box, unless something else was written there meanwhile.
      if (!drafts.get(key)) {
        drafts.set(key, said);
        setText(said);
      }
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      shell.toast(`No se pudo comentar: ${(e as Error).message}`);
    }
  };
  return (
    <div className="composer">
      <textarea
        id="dcomment"
        ref={area}
        rows={3}
        maxLength={4000}
        placeholder={`Comentar en ${tab === 'pr' ? w.change.the : w.issue.the}… ronin lo lee con el resto de la conversación`}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          drafts.set(key, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send();
          if (e.key === 'Escape') e.currentTarget.blur();
        }}
      />
      <div className="cf">
        <span>
          Comentas como {session.me} en {(tab === 'pr' ? w.change : w.issue).ref(number)}. Sin mencionar a ronin, lo lee con el resto cuando lo trabaja.
        </span>
        <span className="kbd-hint">
          <kbd>Ctrl</kbd> <kbd>Enter</kbd>
        </span>
        <button className="btn-s primary" id="dcomment-send" disabled={!text.trim()} onClick={() => void send()}>
          Comentar
        </button>
      </div>
    </div>
  );
}

// The issue's or the PR's tab: the other one's link when it's not the
// item itself, its body and its conversation.
// A work of another tracker (#501, B5b), as the issue's page draws it: its
// key and its link to the tracker, its body and its last comments.
export function workDoc(work: ItemDetail['work']): Doc | undefined {
  return (
    work && {
      number: 0,
      title: work.title,
      body: work.body,
      author: '',
      createdAt: '',
      url: work.url,
      state: work.status === 'open' ? 'OPEN' : 'CLOSED',
      labels: [],
      comments: work.comments,
    }
  );
}

function WorkPage({ item, d }: { item: SnapshotItem; d: ItemDetail }) {
  const work = d.work!;
  const doc = workDoc(work)!;
  const asked = useAsked(item.id, null, d.pr?.number);
  const n = doc.comments.length + asked.commands.length;
  return (
    <>
      <div className="page">
        <a className="other" href={work.url} target="_blank" rel="noopener">
          {work.title}{' '}
          <span className="m">
            {work.key} en {work.tracker} ↗
          </span>
        </a>
        <div className="meta">
          <span className="chip plain">{work.stateName}</span>
        </div>
        <Body body={work.body} repo={item.repo} />
      </div>
      <SpecThread item={item} />
      <section className="conv">
        <h3>
          Comentarios en {work.tracker}
          {n ? (
            <>
              {' '}
              <span className="c">{n}</span>
            </>
          ) : null}
        </h3>
        {n ? <Comments doc={doc} ronin={d.ronin} repo={item.repo} asked={asked} item={item.id} /> : <p className="m">Nadie comentó todavía.</p>}
        <p className="m">
          Para comentar, hazlo en {work.tracker}: el tablero todavía no comenta con tu cuenta de {work.tracker}.
        </p>
      </section>
    </>
  );
}

export function DocPage({ item, d, tab }: { item: SnapshotItem; d: ItemDetail; tab: 'issue' | 'pr' }) {
  if (tab === 'issue' && !d.issue && d.work) return <WorkPage item={item} d={d} />;
  return <DiscussionPage item={item} d={d} tab={tab} />;
}

function DiscussionPage({ item, d, tab }: { item: SnapshotItem; d: ItemDetail; tab: 'issue' | 'pr' }) {
  const session = useSession();
  const w = useWords()(item.repo);
  const doc = (tab === 'issue' ? d.issue : d.pr)!;
  const other = (tab === 'issue') !== (item.kind === 'issue');
  useShellVersion();
  const asked = useAsked(item.id, doc.number);
  // What was just written here counts too: the first comment of an issue shows at once.
  const n = conversation(doc, asked.commands).length + pendingOn(item.repo, doc.number, doc.comments).length;
  return (
    <>
      <div className="page">
        {other && (
          <a className="other" href={doc.url} target="_blank" rel="noopener">
            {doc.title}{' '}
            <span className="m">
              {capital((tab === 'pr' ? w.change : w.issue).one)} {(tab === 'pr' ? w.change : w.issue).ref(doc.number)} ↗
            </span>
          </a>
        )}
        <div className="meta">
          <Avatar login={doc.author} />
          <b>{doc.author}</b>
          <span>{when(doc.createdAt)}</span>
        </div>
        {tab === 'pr' && <PrState item={item} doc={doc} />}
        {tab === 'pr' && sameLogin(doc.author, d.ronin) ? <PrBody body={doc.body} repo={item.repo} /> : <Body body={doc.body} repo={item.repo} />}
      </div>
      {tab === 'issue' && <SpecThread item={item} />}
      <section className="conv">
        <h3>
          Comentarios {tab === 'pr' ? w.change.of : w.issue.of}
          {n ? (
            <>
              {' '}
              <span className="c">{n}</span>
            </>
          ) : null}
        </h3>
        {session.can(item.repo, 'acciones') && <Composer item={item} tab={tab} number={doc.number} />}
        {n ? <Comments doc={doc} ronin={d.ronin} repo={item.repo} asked={asked} item={item.id} /> : <p className="m">Nadie comentó todavía.</p>}
      </section>
    </>
  );
}
