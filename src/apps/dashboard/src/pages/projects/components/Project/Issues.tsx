import { useRef } from 'react';
import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { useSession, useShellVersion, useSnapshot, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { tip } from '@apps/dashboard/src/lib/tip.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { openIssue } from '@apps/dashboard/src/shell/sidebar/ProjectRow.js';
import { DelegateBar } from './DelegateBar.js';
import { ActivityLine } from './ActivityLine.js';
import { Needs } from './Needs.js';
import { Person } from './Person.js';
import { OrderNotice } from './OrderNotice.js';
import { activityOf, changesShown, delegable, doneRule, markedAfter, stateTone, whyNot, type PageIssue, type ProjectPage } from './model.js';

// Its issues (#954): each with its state in the tracker, its changes and
// what ronin does with it. A row opens the issue.
export function Issues({
  p,
  chosen,
  onMark,
  onRead,
}: {
  p: ProjectPage;
  chosen: PageIssue[];
  onMark: (items: ReadonlySet<string>) => void;
  onRead: () => void;
}) {
  useShellVersion();
  const snap = useSnapshot();
  const w = useWords()(p.repo);
  const session = useSession();
  const free = session.can(p.repo, 'acciones') ? p.issues.filter(delegable) : [];
  const on = new Set(chosen.map((i) => i.item));
  // The last one clicked, where a range starts, and whether Shift is held.
  const last = useRef<string | null>(null);
  const shift = useRef(false);
  const toggle = (item: string, yes: boolean) => {
    onMark(markedAfter(p.issues, on, item, yes, shift.current ? last.current : null));
    last.current = item;
  };
  if (!p.issues.length)
    return (
      <div className="page">
        <p className="m">
          {p.trackerName} no tiene {w.issue.many} en {p.term.article === 'el' ? 'este' : 'esta'} {p.term.one} todavía.
        </p>
      </div>
    );
  return (
    <div className="page proj-w">
      <OrderNotice p={p} onRead={onRead} />
      {free.length ? (
        <div className="mk-some">
          {free.length} por hacer
          {free.length > 1 ? (
            <span className="kbd-hint">
              <kbd>Shift</kbd> para marcar un rango
            </span>
          ) : null}
        </div>
      ) : null}
      <table className="padm-t proj-t">
        <thead>
          <tr>
            {free.length ? <th className="mk" aria-label="Marcar" /> : null}
            <th className="hide-m">Clave</th>
            <th>Descripción</th>
            <th className="who hide-m">
              <span>Responsable</span>
            </th>
            <th>Estado</th>
          </tr>
        </thead>
        <tbody>
          {p.issues.map((issue) => {
            const item = snap.items.find((i) => i.id === issue.item);
            const changes = changesShown(issue, item);
            const why = whyNot(issue, w);
            const activity = activityOf(issue, item);
            return (
              <tr
                key={issue.item}
                tabIndex={0}
                className={on.has(issue.item) ? 'on' : ''}
                data-id={issue.item}
                onClick={() => openIssue(p, issue)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && e.target === e.currentTarget) openIssue(p, issue);
                }}
              >
                {free.length ? (
                  <td
                    className="mk"
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => {
                      shift.current = e.shiftKey;
                      // Shift would select the text in between.
                      if (e.shiftKey) e.preventDefault();
                    }}
                    onKeyDown={(e) => {
                      shift.current = e.shiftKey;
                    }}
                  >
                    <label {...(why ? tip(why) : {})}>
                      <input
                        type="checkbox"
                        className="reu-chk"
                        checked={on.has(issue.item)}
                        disabled={Boolean(why)}
                        aria-label={why ? `${shortKey(issue.key)}: ${why}` : `Marcar ${shortKey(issue.key)}`}
                        onChange={(e) => toggle(issue.item, e.target.checked)}
                      />
                    </label>
                  </td>
                ) : null}
                <td className="key hide-m">
                  <GhIcon kind="issue" state={issue.done ? 'completed' : issue.open ? 'open' : 'not_planned'} repo={p.repo} />
                  {shortKey(issue.key)}
                </td>
                <td className="ti">
                  <span className="tt">{issue.title}</span>
                  <div className={`meta${changes.length || activity || issue.waits?.length ? '' : ' only-m'}`}>
                    <span className="only-m">{shortKey(issue.key)}</span>
                    {changes.map((c) => (
                      <span key={c.number} className="prs">
                        <GhIcon kind="pr" state={c.state} repo={p.repo} />
                        <span className={c.state === 'closed' ? 'old' : ''}>{w.change.ref(c.number)}</span>
                      </span>
                    ))}
                    <Needs p={p} issue={issue} />
                    {activity ? <ActivityLine at={activity} /> : null}
                  </div>
                </td>
                <td className="who hide-m">
                  <Person issue={issue} />
                </td>
                <td className="st">
                  <span className={`chip ${stateTone(issue, item)}`}>{issue.state}</span>
                  <span className="only-m">
                    <Person issue={issue} />
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="m">{doneRule(p, w)}</p>
      {chosen.length ? <DelegateBar p={p} chosen={chosen} onMark={onMark} onRead={onRead} /> : null}
    </div>
  );
}
