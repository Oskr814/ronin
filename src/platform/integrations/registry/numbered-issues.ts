import type { ExternalRef } from '../contract/common.js';
import type { ProjectRef } from '../contract/code.js';
import type { IssuesIntegration } from '../contract/issues.js';
import { IntegrationError } from '../contract/errors.js';
import { codeOf } from './code-of.js';
import { issuesOf } from './issues-of.js';
import { connectionRegistry } from './registry.js';

// The issues of a repo that people call by a number (#12), as ronin's
// runs and the tick name them (#970, stage 2): the repo's tracker (issuesOf)
// when it numbers its works by repo (GitHub Issues, workRef); otherwise (a
// repo whose tracker is Linear or JIRA) the GitHub connection of its code,
// which numbers its issues as before. Where neither does: not_found.

export interface NumberedIssues {
  issues: IssuesIntegration;
  project: ProjectRef;
  // The ref of the issue with that number.
  ref(number: number): ExternalRef;
}

export async function numberedIssues(repo: string): Promise<NumberedIssues> {
  const tracker = await issuesOf(repo);
  if (tracker.issues.workRef) return numbered(tracker.issues, tracker.project);

  const code = await codeOf(repo);
  const issues = code.integration === 'github' ? await connectionRegistry().resolve(code.connectionId, 'issues') : null;
  if (!issues?.workRef) throw new IntegrationError('not_found', `${repo} no tiene issues en GitHub`);

  return numbered(issues, code.project);
}

function numbered(issues: IssuesIntegration, project: ProjectRef): NumberedIssues {
  const workRef = issues.workRef!.bind(issues);

  return { issues, project, ref: (number) => workRef(project, number) };
}
