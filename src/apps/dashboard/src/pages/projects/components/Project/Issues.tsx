import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { useShellVersion, useSnapshot, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { openIssue } from '@apps/dashboard/src/shell/sidebar/ProjectRow.js';
import { changesShown, doneRule, roninText, stateTone, type ProjectPage } from './model.js';

// Its issues (#954): each with its state in the tracker, its changes and
// what ronin does with it. A row opens the issue.
export function Issues({ p }: { p: ProjectPage }) {
  useShellVersion();
  const snap = useSnapshot();
  const w = useWords()(p.repo);
  if (!p.issues.length)
    return (
      <div className="page">
        <p className="m">
          {p.trackerName} no tiene {w.issue.many} en {p.term.article === 'el' ? 'este' : 'esta'} {p.term.one} todavía.
        </p>
      </div>
    );
  return (
    <div className="page">
      <table className="padm-t proj-t">
        <thead>
          <tr>
            <th>{capital(w.issue.one)}</th>
            <th>En {p.trackerName}</th>
            <th className="hide-m">{capital(w.change.one)}</th>
            <th className="hide-m">ronin</th>
          </tr>
        </thead>
        <tbody>
          {p.issues.map((issue) => {
            const item = snap.items.find((i) => i.id === issue.item);
            const changes = changesShown(issue, item);
            return (
              <tr
                key={issue.item}
                tabIndex={0}
                data-id={issue.item}
                onClick={() => openIssue(p, issue)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') openIssue(p, issue);
                }}
              >
                <td>
                  <GhIcon kind="issue" state={issue.done ? 'completed' : issue.open ? 'open' : 'not_planned'} repo={p.repo} />
                  <span className="tt">{issue.title}</span>
                  <small>
                    {shortKey(issue.key)}
                    {/* On a phone, what its last two columns say. */}
                    <span className="only-m"> · {[...changes.map((c) => w.change.ref(c.number)), roninText(issue, item)].join(' · ')}</span>
                  </small>
                </td>
                <td>
                  <span className={`chip ${stateTone(issue, item)}`}>{issue.state}</span>
                </td>
                <td className="hide-m">
                  {changes.length ? (
                    <div className="proj-prs">
                      {changes.map((c) => (
                        <span key={c.number} className={c.state === 'closed' ? 'old' : ''}>
                          <GhIcon kind="pr" state={c.state} repo={p.repo} />
                          {w.change.ref(c.number)}
                          {c.author ? <small> de {c.author}</small> : null}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <small>sin {w.change.one}</small>
                  )}
                </td>
                <td className="hide-m m">{roninText(issue, item)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="m">{doneRule(p, w)}</p>
    </div>
  );
}
