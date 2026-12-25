import { initials } from '@apps/dashboard/src/shell/workspace.js';
import { tip } from '@apps/dashboard/src/lib/tip.js';
import type { PageIssue } from './model.js';

// Who answers for an issue: its assignee in the tracker, which for a
// delegated one is who delegated it (domains/model/responsible.ts).
export function Person({ issue }: { issue: PageIssue }) {
  const name = issue.assignee ?? null;
  const said = name ?? 'Sin asignar';

  return (
    <span className={`pson${name ? '' : ' none'}`} {...tip(said)}>
      <span className="av" aria-hidden="true">
        {name ? (
          initials(name)
        ) : (
          <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor">
            <circle cx="8" cy="5.4" r="2.9" />
            <path d="M2.6 14c.3-3 2.5-4.6 5.4-4.6s5.1 1.6 5.4 4.6z" />
          </svg>
        )}
      </span>
      <span className="nm">{said}</span>
    </span>
  );
}
