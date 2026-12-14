import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { GithubClient } from './client.js';
import { GithubCode } from './code.js';

// What ronin kept in GitHub's labels before the model kept it (#970): which
// pull requests merged on their own (ronin:auto-merge), how a spec's pull
// request went (ronin:ready…), and the issue of each finding of an
// exploration (ronin:propuesta). ronin doesn't use labels anymore, and the
// contract doesn't know them: these reads are only for the imports that
// bring them into the model once per repo (migrations 0073 and 0075), with
// the client of the repo's GitHub connection.

// The client of a GitHub code connection; null for another integration,
// which never had ronin's labels.
export function githubClientOf(code: CodeIntegration): GithubClient | null {
  return code instanceof GithubCode ? code.client : null;
}

// An open pull request with what the imports read of it.
export interface LabeledPull {
  number: number;
  headRefName: string;
  labels: string[];
  author: string | null;
  assignees: string[];
}

interface RestPull {
  number: number;
  head: { ref: string };
  labels: Array<{ name: string }>;
  user: { login: string } | null;
  assignees?: Array<{ login: string }> | null;
}

interface RestLabeledIssue {
  number: number;
  body: string | null;
  state: string;
  labels: Array<{ name: string } | string>;
  pull_request?: unknown;
}

// Every open pull request of the repo (`owner/name`).
export async function openPullsWithLabels(client: GithubClient, repo: string): Promise<LabeledPull[]> {
  const pulls = await client.paginate<RestPull>(`/repos/${repo}/pulls?state=open&per_page=100`);

  return pulls.map((pull) => ({
    number: pull.number,
    headRefName: pull.head.ref,
    labels: pull.labels.map((l) => l.name),
    author: pull.user?.login ?? null,
    assignees: (pull.assignees ?? []).map((a) => a.login),
  }));
}

// The labels of one issue or pull request.
export async function labelsOf(client: GithubClient, repo: string, number: number): Promise<string[]> {
  const { data } = await client.rest<RestLabeledIssue>('GET', `/repos/${repo}/issues/${number}`);

  return data.labels.map(nameOf);
}

// Every issue of the repo, open or closed, with that label, with its body.
// Pull requests share the list, and are left out.
export async function issuesWithLabel(client: GithubClient, repo: string, label: string): Promise<Array<{ number: number; body: string; state: string }>> {
  const issues = await client.paginate<RestLabeledIssue>(`/repos/${repo}/issues?state=all&labels=${encodeURIComponent(label)}&per_page=100`);

  return issues
    .filter((issue) => !issue.pull_request && issue.labels.map(nameOf).includes(label))
    .map((issue) => ({ number: issue.number, body: issue.body ?? '', state: issue.state }));
}

const nameOf = (label: { name: string } | string) => (typeof label === 'string' ? label : label.name);
