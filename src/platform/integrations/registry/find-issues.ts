import { issuesOf } from './issues-of.js';

// What an agent sees of an issue it looks for: what people call it, and
// enough to tell whether it's the same.
export interface FoundIssue {
  issue: string;
  title: string;
  state: string;
  url: string;
}

const MAX_FOUND = 15;

// The issues of the repo's tracker, whichever it is, that its own search
// finds (#1294): what tells an agent there's one already.
export async function findIssues(repo: string, query: string): Promise<{ tracker: string; issues: FoundIssue[] }> {
  const { issues, integration, project } = await issuesOf(repo);
  const found = await issues.search(query, { first: MAX_FOUND, project });

  return { tracker: integration, issues: found.map((work) => ({ issue: work.key, title: work.title, state: work.stateName || work.status, url: work.url })) };
}
