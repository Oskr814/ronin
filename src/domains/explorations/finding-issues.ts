import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { githubClientOf, issuesWithLabel } from '@platform/integrations/github/legacy-labels.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { labelsImported, markLabelsImported } from '@platform/state/local-state.js';
import { log } from '@platform/logger.js';
import { normalizeHuella } from './memory.js';
import type { IssueId } from './types.js';

// The issue an exploration opened for each finding, in the model (#970,
// migration 0075): what a retry, or approving a finding already sent to
// development (#379), looks for so it never opens a second one. ronin found
// it on GitHub by its ronin:propuesta label and the finding's key in its
// body; it doesn't use labels anymore, and another tracker (Linear) found it
// by the key alone (its create is once per key, and still is).
//
// A finding's id isn't who it is: the ids start over when an exploration
// pull request closes without merging (its findings never reach the base),
// so a new F-0002 isn't the F-0002 whose issue went out from that pull
// request. Before #970 the label's search had the same hole, and the
// tracker's key too. Each row keeps the fingerprint of the finding that
// opened it (its huella, migration 0077), and a finding only takes an
// issue whose fingerprint is its own.

// The label the issues of a finding had on GitHub: only the import reads it,
// and ronin doesn't write it.
const LEGACY_PROPOSAL_LABEL = 'ronin:propuesta';

// The finding's key as its issue's body carries it (pr.ts's findingIssueKey).
const KEY_IN_BODY = /ronin-ficha:([^\s`]+\/[^\s`]+)/;

// A finding as the model keys it: its app and its id.
export const findingOf = (appName: string, id: string) => `${appName}/${id}`;

// Who a finding is, beyond its id: its huella, normalized as the dedup
// reads it (memory.ts), so the same finding always gives the same one.
export const fingerprintOf = (huella: string) => normalizeHuella(huella).join('|');

// The key a tracker creates the finding's work with (once per key): the
// visible one of its issue (pr.ts's findingIssueKey) and a short hash of
// its fingerprint, so a new finding with an old id doesn't get the old work.
export function findingWorkKey(issueKey: string, fingerprint: string): string {
  return `${issueKey}:${createHash('sha256').update(fingerprint).digest('hex').slice(0, 8)}`;
}

// The finding's issue, when the model has one of its own: a row of another
// finding with the same id (another fingerprint) doesn't count. A row made
// before fingerprints (0077) counts for any, as it did.
export async function findingIssue(db: Db, repo: string, finding: string, fingerprint: string): Promise<IssueId | null> {
  const row = await db.selectFrom('finding_issues').select(['issue', 'fingerprint']).where('repo', '=', repo).where('finding', '=', finding).executeTakeFirst();
  if (!row) return null;

  if (row.fingerprint !== null && row.fingerprint !== fingerprint) {
    log.info(`exploración: ${finding} no es la ficha del issue ${row.issue}, que abrió otra con el mismo id: abre uno propio`);
    return null;
  }

  return issueIdOf(row.issue);
}

// Once: the first issue of a finding is the one it keeps. A row of another
// finding with the same id (another fingerprint) gives its place.
export async function recordFindingIssue(db: Db, repo: string, finding: string, fingerprint: string, issue: IssueId): Promise<void> {
  await db
    .insertInto('finding_issues')
    .values({ repo, finding, fingerprint, issue: String(issue) })
    .onConflict((oc) =>
      oc
        .columns(['repo', 'finding'])
        .doUpdateSet({ issue: String(issue), fingerprint, created_at: sql<string>`now()` })
        .where('finding_issues.fingerprint', 'is not', null)
        .where('finding_issues.fingerprint', '<>', fingerprint),
    )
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
