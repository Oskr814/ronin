import type { Db } from '@platform/db/db.js';
import type { GithubRead } from './github.js';
import type { GithubState, OpenPr } from './types.js';

// What the dashboard lists of a repository, in the base (#1293, 0113): what
// github.ts read of it, there after a restart, before anyone asks GitHub.

// Without the error of a read that failed.
export type RepoRead = Omit<GithubRead, 'error'>;

type Closed = Exclude<GithubState, 'open' | 'draft'>;
const isIssueState = (state: GithubState | undefined): state is 'completed' | 'not_planned' => state === 'completed' || state === 'not_planned';

export async function loadRepoRead(db: Db, repo: string): Promise<RepoRead | null> {
  const read = await db.selectFrom('repo_reads').select('read_at').where('repo', '=', repo).executeTakeFirst();
  if (!read) return null;

  const [changes, issues] = await Promise.all([
    db.selectFrom('repo_changes').selectAll().where('repo', '=', repo).orderBy('position').execute(),
    db.selectFrom('repo_issues').selectAll().where('repo', '=', repo).orderBy('position').execute(),
  ]);
  const open = changes.filter((c) => c.state === 'open' && c.shown);
  const closed = [...issues, ...changes].filter((c) => c.state !== 'open');

  return {
    repo,
    fetchedAt: new Date(read.read_at).toISOString(),
    openIssues: issues.filter((i) => i.state === 'open').map((i) => ({ number: i.number, title: i.title, url: i.url })),
    prs: open.map((c) => c.shown as unknown as OpenPr),
    closing: Object.fromEntries(open.map((c) => [c.number, c.closes])),
    closed: Object.fromEntries(closed.map((c) => [c.number, c.state as Closed])),
    closedTitles: Object.fromEntries(closed.filter((c) => c.title).map((c) => [c.number, c.title])),
    closedBy: Object.fromEntries(issues.flatMap((i) => (i.closed_by === null ? [] : [[i.number, i.closed_by]]))),
  };
}

// The whole read in place of the one before: what it no longer has, goes.
export async function saveRepoRead(db: Db, read: RepoRead): Promise<void> {
  const { repo, closed = {}, closedTitles = {}, closedBy = {} } = read;
  const open = new Set([...read.prs, ...read.openIssues].map((i) => i.number));
  const ended = Object.keys(closed)
    .map(Number)
    .filter((n) => !open.has(n));
  const changes = [
    ...read.prs.map((pr) => ({
      number: pr.number,
      state: 'open',
      title: pr.title,
      shown: JSON.stringify(pr),
      closes: JSON.stringify(read.closing[pr.number] ?? []),
    })),
    ...ended
      .filter((n) => !isIssueState(closed[n]))
      .map((n) => ({ number: n, state: closed[n]!, title: closedTitles[n] ?? '', shown: null, closes: JSON.stringify([]) })),
  ];
  const issues = [
    ...read.openIssues.map((i) => ({ number: i.number, state: 'open', title: i.title, url: i.url, closed_by: null })),
    ...ended
      .filter((n) => isIssueState(closed[n]))
      .map((n) => ({ number: n, state: closed[n]!, title: closedTitles[n] ?? '', url: '', closed_by: closedBy[n] ?? null })),
  ];
  const at = new Date(read.fetchedAt || Date.now()).toISOString();

  await db.transaction().execute(async (trx) => {
    // First its row: two saves of the same repository go one after the other.
    await trx
      .insertInto('repo_reads')
      .values({ repo, read_at: at })
      .onConflict((oc) => oc.column('repo').doUpdateSet({ read_at: at }))
      .execute();
    await trx.deleteFrom('repo_changes').where('repo', '=', repo).execute();
    await trx.deleteFrom('repo_issues').where('repo', '=', repo).execute();
    if (changes.length)
      await trx
        .insertInto('repo_changes')
        .values(changes.map((c, position) => ({ repo, position, ...c })))
        .execute();
    if (issues.length)
      await trx
        .insertInto('repo_issues')
        .values(issues.map((i, position) => ({ repo, position, ...i })))
        .execute();
  });
}
