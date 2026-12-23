import { type ItemDetail, type SnapshotItem, useSession, useShellVersion, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { pendingOn } from '@apps/dashboard/src/shell/pending.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Avatar, sameLogin } from './model.js';
import { Body } from './components/Doc/Body.js';
import { Comments } from './components/Doc/Comments.js';
import { Composer } from './components/Doc/Composer.js';
import { conversation, withoutSlices, workDoc } from './components/Doc/model.js';
import { PrBody } from './components/Doc/PrBody.js';
import { PrState } from './components/Doc/PrState.js';
import { Slices } from './components/Doc/Slices.js';
import { useAsked } from './components/Doc/useAsked.js';

// What other pages and Archivos take from here.
export { Body } from './components/Doc/Body.js';
export { Comments } from './components/Doc/Comments.js';
export { conversation, workDoc } from './components/Doc/model.js';
export { useAsked, type Asked } from './components/Doc/useAsked.js';
export { useExpanded } from './components/Doc/useExpanded.js';

// An issue or a PR as its tab shows it (#85): its body, where a PR stands,
// and its conversation as GitHub shows it. A portal request's Issue tab
// shows them too.

// The issue's body without the checklist of its slices, which are listed
// under it with how each one stands.
const issueBody = (item: SnapshotItem, body: string) => (item.slices?.length ? withoutSlices(body) : body);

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
        <Body body={issueBody(item, work.body)} repo={item.repo} />
        <Slices item={item} />
      </div>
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

// The issue's or the PR's tab: the other one's link when it's not the
// item itself, its body and its conversation.
// Nothing to show (#1001): an issue the tab no longer has, or a change not read.
export function DocPage({ item, d, tab }: { item: SnapshotItem; d: ItemDetail; tab: 'issue' | 'pr' }) {
  if (tab === 'issue' && !d.issue && d.work) return <WorkPage item={item} d={d} />;

  const doc = tab === 'issue' ? d.issue : d.pr;
  if (!doc) return <NoDoc item={item} tab={tab} />;

  return <DiscussionPage item={item} d={d} doc={doc} tab={tab} />;
}

function NoDoc({ item, tab }: { item: SnapshotItem; tab: 'issue' | 'pr' }) {
  const w = useWords()(item.repo);

  return (
    <div className="page">
      <p className="m">Sin {tab === 'pr' ? w.change.one : w.issue.one} que mostrar.</p>
      {tab === 'issue' && <Slices item={item} />}
    </div>
  );
}

function DiscussionPage({
  item,
  d,
  doc,
  tab,
}: {
  item: SnapshotItem;
  d: ItemDetail;
  doc: NonNullable<ItemDetail['issue'] | ItemDetail['pr']>;
  tab: 'issue' | 'pr';
}) {
  const session = useSession();
  const w = useWords()(item.repo);
  const other = (tab === 'issue') !== (item.kind === 'issue');
  const words = tab === 'pr' ? w.change : w.issue;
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
              {capital(words.one)} {words.ref(doc.number)} ↗
            </span>
          </a>
        )}
        <div className="meta">
          <Avatar login={doc.author} />
          <b>{doc.author}</b>
          <span>{when(doc.createdAt)}</span>
          {/* Its own tab's link, where the head's chip was: the other's has it in its title. */}
          {!other && (
            <a className="m" href={doc.url} target="_blank" rel="noopener">
              {capital(words.one)} {words.ref(doc.number)} ↗
            </a>
          )}
        </div>
        {tab === 'pr' && <PrState doc={doc} />}
        {tab === 'pr' && sameLogin(doc.author, d.ronin) ? (
          <PrBody body={doc.body} repo={item.repo} />
        ) : (
          <Body body={tab === 'issue' ? issueBody(item, doc.body) : doc.body} repo={item.repo} />
        )}
        {tab === 'issue' && <Slices item={item} />}
      </div>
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
        {doc.readOnly ? (
          <p className="m">Este issue es de GitHub y no del tracker de este workspace: aquí solo se puede leer.</p>
        ) : (
          session.can(item.repo, 'acciones') && <Composer item={item} tab={tab} number={doc.number} />
        )}
        {n ? <Comments doc={doc} ronin={d.ronin} repo={item.repo} asked={asked} item={item.id} /> : <p className="m">Nadie comentó todavía.</p>}
      </section>
    </>
  );
}
