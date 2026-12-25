import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { tip } from '@apps/dashboard/src/lib/tip.js';
import { openIssue } from '@apps/dashboard/src/shell/sidebar/ProjectRow.js';
import type { PageIssue, ProjectPage } from './model.js';

// The issues it waits for, shown as its changes are: an icon and their key,
// which opens them. One that's done isn't waited for any more.
export function Needs({ p, issue }: { p: ProjectPage; issue: PageIssue }) {
  const found = (issue.waits ?? []).map((x) => ({ ...x, issue: p.issues.find((i) => i.item === x.item) }));
  const needs = issue.done ? [] : found.filter((x) => !x.issue?.done);
  if (!needs.length) return null;

  return (
    <span className="needs">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3.5 1.75h9M3.5 14.25h9M4.75 1.75v2.5L8 8l3.25-3.75v-2.5M4.75 14.25v-2.5L8 8l3.25 3.75v2.5" />
      </svg>
      {needs.map((x) => {
        const said = `Espera a ${shortKey(x.key)}${x.issue ? `: ${x.issue.title}` : ''}`;

        return (
          <button
            key={x.item}
            className="link"
            aria-label={said}
            {...tip(said)}
            onClick={(e) => {
              e.stopPropagation();
              openIssue(p, x.issue ?? { item: x.item, title: x.key });
            }}
          >
            {shortKey(x.key)}
          </button>
        );
      })}
    </span>
  );
}
