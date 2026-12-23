import type { ExternalRef } from '../contract/common.js';
import type { ProjectRef } from '../contract/code.js';
import type { IssuesIntegration } from '../contract/issues.js';
import { IntegrationError } from '../contract/errors.js';
import { codeOf } from './code-of.js';
import { issuesOf } from './issues-of.js';
import { connectionRegistry } from './registry.js';

// The issues of a repo that people call by a number (#12), as ronin's runs
// and the tick name them (#970, stage 2): its tracker's (issuesOf), when it
// numbers its works by repo (GitHub Issues, workRef). With Linear or JIRA
// there are none: their issues go by their key, and what ronin writes,
// creates or lists never goes to the GitHub issues of the code (#1294).

export interface NumberedIssues {
  issues: IssuesIntegration;
  project: ProjectRef;
  // The ref of the issue with that number.
  ref(number: number): ExternalRef;
  // They're the code's GitHub issues, not the workspace's tracker's (issueByNumber).
  outsideTracker?: true;
}

export async function numberedIssues(repo: string): Promise<NumberedIssues> {
  const tracker = await issuesOf(repo);
  if (!tracker.issues.workRef)
    throw new IntegrationError('not_found', `Los issues de ${repo} no están en GitHub Issues: se nombran por su clave, no por un número`);

  return numbered(tracker.issues, tracker.project);
}

// One issue someone already names by its number, also a GitHub one of a repo
// whose workspace moved to Linear or JIRA: to read it (its URL, opened by
// hand), and to end what ronin started there before (a portal request of
// before #838, an exploration's finding). Never to create or list.
export async function issueByNumber(repo: string): Promise<NumberedIssues> {
  const tracker = await issuesOf(repo);
  if (tracker.issues.workRef) return numbered(tracker.issues, tracker.project);

  const code = await codeOf(repo);
  const issues = code.integration === 'github' ? await connectionRegistry().resolve(code.connectionId, 'issues') : null;
  if (!issues?.workRef) throw new IntegrationError('not_found', `${repo} no tiene issues en GitHub`);

  return { ...numbered(issues, code.project), outsideTracker: true };
}

// The same, for what the dashboard lists and searches: null where the tracker
// doesn't number its works by repo (Linear, JIRA): those go by their key;
// and where the repo has no tracker.
export async function trackerNumbered(repo: string): Promise<NumberedIssues | null> {
  const tracker = await issuesOf(repo).catch((error: unknown) => {
    if (error instanceof IntegrationError && error.code === 'not_found') return null;
    throw error;
  });
  if (!tracker) return null;

  return tracker.issues.workRef ? numbered(tracker.issues, tracker.project) : null;
}

function numbered(issues: IssuesIntegration, project: ProjectRef): NumberedIssues {
  const workRef = issues.workRef!.bind(issues);

  return { issues, project, ref: (number) => workRef(project, number) };
}
