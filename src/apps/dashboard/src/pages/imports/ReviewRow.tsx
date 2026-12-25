import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { repoShort } from '@apps/dashboard/src/lib/format.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { whyText, type Pick, type ReviewIssue, type ReviewPr } from './model.js';

// An issue of the review (#1292), with what was found for it. One whose pull
// request is of several issues says so until someone picks whose it is.
export function ReviewRow({
  issue,
  pick,
  unresolved,
  repos,
  words: w,
  searched,
  onToggle,
  onMove,
}: {
  issue: ReviewIssue;
  pick: Pick;
  unresolved: ReviewPr[];
  repos: string[];
  words: Words;
  searched: boolean;
  onToggle: (pr: ReviewPr) => void;
  onMove: (repo: string) => void;
}) {
  const shown = issue.prs.filter((p) => p.repo === pick.repo);
  const elsewhere = issue.prs.length - shown.length;
  const notes = [shortKey(issue.key), issue.state, ...(issue.inRonin ? ['ya está en el tablero'] : [])];

  return (
    <tr className={unresolved.length ? 'odd' : ''}>
      <td>
        <GhIcon kind="issue" state={issue.done ? 'completed' : issue.open ? 'open' : 'not_planned'} repo={pick.repo} />
        <span className="tt">{issue.title}</span>
        <small>{notes.join(' · ')}</small>
        {issue.repo === null ? (
          <small className="bad">Su repositorio no está en el workspace: no se importa.</small>
        ) : repos.length > 1 && !issue.inRonin ? (
          <select aria-label={`Repositorio de ${shortKey(issue.key)}`} value={pick.repo} onChange={(e) => onMove(e.target.value)}>
            {repos.map((r) => (
              <option key={r} value={r}>
                {repoShort(r)}
              </option>
            ))}
          </select>
        ) : null}
      </td>
      <td>
        {shown.map((pr) => (
          <label key={pr.number} className="check">
            <input type="checkbox" checked={pick.prs.includes(pr.number)} onChange={() => onToggle(pr)} />
            <span>
              <GhIcon kind="pr" state={pr.state} repo={pr.repo} /> <b>{w.change.ref(pr.number)}</b> {pr.title}
              <small>
                {whyText(pr, w)}
                {pr.others.length ? `, y nombra a ${pr.others.map(shortKey).join(', ')}` : ''}
                {pr.author ? ` · de ${pr.author}` : ''}
              </small>
            </span>
          </label>
        ))}
        {!shown.length && searched ? <small className="none">sin {w.change.many}</small> : null}
        {elsewhere > 0 && <small>{elsewhere === 1 ? 'Hay otro' : `Hay otros ${elsewhere}`} en otro repositorio.</small>}
        {unresolved.length > 0 && (
          <small className="bad" role="status">
            No se sabe de cuál {w.issue.one} es {unresolved.map((p) => w.change.ref(p.number)).join(', ')}: márcalo donde va, o decídelo después desde su
            página.
          </small>
        )}
      </td>
    </tr>
  );
}
