import { showDoc, useKnownItem, useShell, useWatchedItem, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { RunDot } from '@apps/dashboard/src/lib/runs.js';
import { Body, Comments, conversation, workDoc } from '@apps/dashboard/src/pages/item/Doc.js';
import { Avatar, checksChip, Chips, GhPill } from '@apps/dashboard/src/pages/item/model.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import type { Detail } from '@apps/dashboard/src/pages/requests/model.js';

// The request's issue and its PR (#158), read as on their page, without
// leaving the request (useWatchedItem), again as GitHub's copy gets old.
// Acting on them (comments, review, actions) stays on their page. The
// issue, GitHub's or another tracker's (#501): its item, d.workItem.
export function GitHub({ d, show, setShow }: { d: Detail; show: 'issue' | 'pr'; setShow: (show: 'issue' | 'pr') => void }) {
  const shell = useShell();
  const w = useWords()(d.repo);
  const issueKey = d.issue ? `${d.repo}#${d.issue.number}` : d.workItem!;
  const issueRef = d.issue ? `${capital(w.issue.one)} ${w.issue.ref(d.issue.number)}` : d.work!.key;
  const isPr = Boolean(show === 'pr' && d.pr);
  const key = isPr ? `${d.repo}#${d.pr}` : issueKey;
  const v = useWatchedItem(key, isPr ? 'pr' : 'issue', d.repo);
  // The PR's checks and review, from the sidebar's issue or PR when it's there.
  const issueItem = useKnownItem(issueKey);
  const prItem = useKnownItem(d.pr ? `${d.repo}#${d.pr}` : '');
  const pr = [issueItem, prItem].map((i) => i?.pr).find((p) => p && p.number === d.pr);
  const checks = checksChip(pr?.checks);
  const dd = v?.detail?.data;
  const doc = dd && (isPr ? dd.pr : (dd.issue ?? workDoc(dd.work)));
  const bar = (
    <div className="pd-ghbar">
      <div className="seg">
        <button aria-pressed={!isPr} onClick={() => setShow('issue')}>
          {issueRef}
        </button>
        {d.pr ? (
          <button aria-pressed={isPr} onClick={() => setShow('pr')}>
            {capital(w.change.one)} {w.change.ref(d.pr)}
            {checks?.[0] === 'crit' && <RunDot state="error" />}
          </button>
        ) : (
          <button disabled>Sin {w.change.one} todavía</button>
        )}
      </div>
      <span className="sp">
        {isPr && doc?.state === 'OPEN' && (
          <button
            className="act-btn"
            onClick={() => {
              showDoc(key, 'files');
              shell.openItem(key);
            }}
          >
            Revisar {w.change.the}
          </button>
        )}
        <button className="gh" onClick={() => shell.openItem(key)}>
          Abrir la ficha
        </button>
        {doc && (
          <a className="gh" href={doc.url} target="_blank" rel="noopener">
            {!isPr && dd?.work ? dd.work.tracker : 'GitHub'} ↗
          </a>
        )}
      </span>
    </div>
  );
  if (!v || !dd || !doc) {
    const error = v?.detail?.error ?? dd?.error;
    return (
      <div>
        {bar}
        <div className="empty">{error ? `No se pudo leer: ${error}` : 'Cargando…'}</div>
      </div>
    );
  }
  const chips: Array<[string, string]> = [];
  if (isPr && checks) chips.push(checks);
  if (isPr && doc.mergeable === 'CONFLICTING') chips.push(['crit', `conflictos con ${doc.baseRefName}`]);
  if (isPr && pr?.reviewDecision === 'APPROVED') chips.push(['ok', 'aprobado']);
  else if (isPr && pr?.reviewDecision === 'CHANGES_REQUESTED') chips.push(['warn', 'cambios pedidos']);
  const facts: string[] = [];
  const item = v.item;
  if (!isPr && item.slices?.length) facts.push(`${item.slices.filter((sl) => sl.status === 'merged').length} de ${item.slices.length} slices mergeadas`);
  if (isPr && doc.headRefName) facts.push(`${doc.headRefName} → ${doc.baseRefName}`);
  return (
    <div>
      {bar}
      <div className="pd-ghhead">
        <h2>
          {doc.title} <span className="n">{doc.number ? `#${doc.number}` : d.work?.key}</span>
        </h2>
        <div className="state">
          <GhPill item={item} d={dd} />
          <Chips chips={chips} />
          {doc.labels.map((l) => (
            <span key={l} className="chip plain">
              {l}
            </span>
          ))}
          {facts.map((f) => (
            <span key={f}>{f}</span>
          ))}
        </div>
      </div>
      <div className="page pd-ghpage">
        {doc.author ? (
          <div className="meta">
            <Avatar login={doc.author} />
            <b>{doc.author}</b>
            <span>{when(doc.createdAt)}</span>
          </div>
        ) : null}
        <Body body={doc.body} repo={d.repo} />
      </div>
      {conversation(doc).length ? <Comments doc={doc} ronin={dd.ronin} repo={d.repo} /> : <p className="m pd-note">Nadie comentó todavía.</p>}
    </div>
  );
}
