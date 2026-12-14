import type { Db } from '@platform/db/db.js';
import { githubClientOf, issuesWithLabel } from '@platform/integrations/github/legacy-labels.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { labelsImported, markLabelsImported } from '@platform/state/local-state.js';
import { log } from '@platform/logger.js';
import type { IssueId } from './types.js';

// The issue an exploration opened for each finding, in the model (#970,
// migration 0075): what a retry, or approving a finding already sent to
// development (#379), looks for so it never opens a second one. ronin found
// it on GitHub by its ronin:propuesta label and the finding's key in its
// body; it doesn't use labels anymore, and another tracker (Linear) found it
// by the key alone (its create is once per key, and still is).

// The label the issues of a finding had on GitHub: only the import reads it,
// and ronin doesn't write it.
const LEGACY_PROPOSAL_LABEL = 'ronin:propuesta';

// The finding's key as its issue's body carries it (pr.ts's findingIssueKey).
const KEY_IN_BODY = /ronin-ficha:([^\s`]+\/[^\s`]+)/;

// A finding as the model keys it: its app and its id.
export const findingOf = (appName: string, id: string) => `${appName}/${id}`;

export async function findingIssue(db: Db, repo: string, finding: string): Promise<IssueId | null> {
  const row = await db.selectFrom('finding_issues').select('issue').where('repo', '=', repo).where('finding', '=', finding).executeTakeFirst();

  return row ? issueIdOf(row.issue) : null;
}

// Once: the first issue of a finding is the one it keeps.
export async function recordFindingIssue(db: Db, repo: string, finding: string, issue: IssueId): Promise<void> {
  await db
    .insertInto('finding_issues')
    .values({ repo, finding, issue: String(issue) })
    .onConflict((oc) => oc.columns(['repo', 'finding']).doNothing())
    .execute();
}

// The GitHub issues with ronin:propuesta, by the key in their body. Never
// over what the model already has. Returns how many it brought.
export async function importFindingIssues(db: Db, repo: string, issues: Array<{ number: number; body: string }>): Promise<number> {
  const rows = issues.flatMap((issue) => {
    const finding = KEY_IN_BODY.exec(issue.body)?.[1];

    return finding ? [{ repo, finding, issue: String(issue.number) }] : [];
  });
  if (rows.length === 0) return 0;

  const made = await db
    .insertInto('finding_issues')
    .values(rows)
    .onConflict((oc) => oc.columns(['repo', 'finding']).doNothing())
    .executeTakeFirst();

  return Number(made.numInsertedOrUpdatedRows ?? 0);
}

// What the label said, brought once per repo (inside withActiveRepo), the
// first time an exploration looks for a finding's issue after the update.
// `github`: whether the repo's issues are GitHub's; another tracker's never
// had the label. Labels aren't the contract's: read with the client of the
// repo's GitHub connection (integrations/github/legacy-labels.ts).
export async function importProposalLabels(db: Db, repo: string, github: boolean): Promise<void> {
  if (await labelsImported('proposals')) return;

  const brought = github ? await importFindingIssues(db, repo, await labeledIssues(repo)) : 0;
  await markLabelsImported('proposals');
  if (github) log.info(`exploración: ${brought} issue(s) de fichas con el label pasaron al modelo`);
}

// The repo's GitHub issues with ronin:propuesta; none where its code isn't
// on GitHub.
async function labeledIssues(repo: string): Promise<Array<{ number: number; body: string }>> {
  const client = githubClientOf((await codeOf(repo)).code);

  return client ? issuesWithLabel(client, repo, LEGACY_PROPOSAL_LABEL) : [];
}

// A GitHub issue's number, or a work's key (ENG-12), as the finding keeps it.
function issueIdOf(issue: string): IssueId {
  return /^\d+$/.test(issue) ? Number(issue) : issue;
}
