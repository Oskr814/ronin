import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { ChangeText } from '@platform/integrations/contract/code-content.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { doneOf } from '@platform/integrations/contract/projects.js';
import { refKey } from '../keys.js';
import { LinkError, linkPr, type LinkedPr } from '../linked-changes.js';
import { linkChildren } from '../projects/links.js';
import { projectById } from '../projects/store.js';
import { adoptTrackerWork } from '../tracker-work.js';
import type { KnownWork } from './plan.js';

// The import once the person confirms it (#1292): each issue a work nobody
// delegated, or a closed one as it ended, with the pull requests picked.
// What it leaves in the work's options:
//
//   imported    when, and by whom
//   followPrs   since when a new pull request that names it is linked on its own (follow.ts)
//   unsurePrs   the ones of several issues, for a person to say whose they are

export interface UnsurePr extends LinkedPr {
  repo: string;
  // The issues it names, this one among them.
  issues: string[];
}

export interface ImportedIssue {
  work: ExternalWork;
  repo: string;
  prs: ChangeText[];
  unsure: UnsurePr[];
}

export interface ImportDone {
  issues: number;
  prs: number;
  // The pull requests that couldn't be linked, and why.
  failed: Array<{ key: string; pr: number; why: string }>;
}

export async function importWorks(
  db: Db,
  issues: ImportedIssue[],
  { login, followSince, projectId }: { login: string; followSince: Date | null; projectId: string | null },
): Promise<ImportDone> {
  const done: ImportDone = { issues: 0, prs: 0, failed: [] };
  for (const { work, repo, prs, unsure } of issues) {
    const { id, created } = await adoptTrackerWork(db, repo, work, login, {
      event: 'work.imported',
      state: work.status === 'open' ? 'new' : doneOf(work) ? 'done' : 'discarded',
      options: {
        imported: { at: new Date().toISOString(), by: login },
        ...(followSince ? { followPrs: followSince.toISOString() } : {}),
      },
    });
    if (created) done.issues += 1;
    if (unsure.length) await markUnsure(db, id, unsure);
    if (projectId) await db.updateTable('works').set({ tracker_project_id: projectId }).where('id', '=', id).where('tracker_project_id', 'is', null).execute();

    for (const pr of prs) {
      try {
        await linkPr(db, repo, work.ref, linkedOf(pr), login);
        done.prs += 1;
      } catch (error) {
        if (!(error instanceof LinkError)) throw error;
        done.failed.push({ key: work.key, pr: pr.number, why: error.message });
      }
    }
  }

  // The ones it had before too.
  const project = projectId ? await projectById(db, projectId) : null;
  if (project) await linkChildren(db, project);
  if (followSince && issues.length) await followFrom(db, [...new Set(issues.map((i) => i.repo))], followSince);

  return done;
}

// Where the look for new pull requests of a repo goes on from (follow.ts).
export const followScope = (repo: string) => `import-prs:${repo}`;

// One opened between the review and the save may already be behind it.
async function followFrom(db: Db, repos: string[], since: Date): Promise<void> {
  const cursor = since.toISOString();
  await db.updateTable('sync_cursors').set({ cursor }).where('scope', 'in', repos.map(followScope)).where('cursor', '>', cursor).execute();
}

export const linkedOf = (pr: ChangeText): LinkedPr => ({
  number: pr.number,
  url: pr.url,
  title: pr.title,
  branch: pr.branch,
  draft: pr.draft,
  headSha: pr.headSha,
  author: pr.author ? (pr.author.login ?? pr.author.id) : null,
  state: pr.state,
});

// Next to the ones it had, each once.
export async function markUnsure(db: Db, workId: string, prs: UnsurePr[]): Promise<void> {
  const row = await db.selectFrom('works').select('options').where('id', '=', workId).executeTakeFirstOrThrow();
  const had = unsureIn(row.options).filter((u) => !prs.some((p) => p.repo === u.repo && p.number === u.number));
  await db
    .updateTable('works')
    .set({ options: sql<string>`options || ${JSON.stringify({ unsurePrs: [...had, ...prs] })}::jsonb` })
    .where('id', '=', workId)
    .execute();
}

const unsureIn = (options: unknown): UnsurePr[] => (options as { unsurePrs?: UnsurePr[] } | null)?.unsurePrs ?? [];

// Those of the work still waiting for someone to say whose they are: one
// the model has is already some issue's.
export async function unsurePrsOf(db: Db, workId: string): Promise<UnsurePr[]> {
  const row = await db.selectFrom('works').select('options').where('id', '=', workId).executeTakeFirst();
  const unsure = unsureIn(row?.options);
  const taken = await takenPrs(
    db,
    unsure.map((u) => refKey(u.repo, u.number)),
  );

  return unsure.filter((u) => !taken.has(refKey(u.repo, u.number)));
}

// Which of these pull requests (`owner/repo#12`) the model has.
export async function takenPrs(db: Db, keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();

  const rows = await db
    .selectFrom('external_refs')
    .select('external_id')
    .where('entity_type', '=', 'change')
    .where('kind', '=', 'change')
    .where('external_id', 'in', keys)
    .execute();

  return new Set(rows.map((r) => r.external_id));
}

// The works the model has of these issues, by their id in the tracker.
export async function knownWorks(db: Db, connectionId: string, ids: string[]): Promise<Map<string, KnownWork>> {
  if (!ids.length) return new Map();

  const rows = await db
    .selectFrom('external_refs')
    .innerJoin('works', 'works.id', 'external_refs.entity_id')
    .leftJoin('projects', 'projects.id', 'works.project_id')
    .select((eb) => [
      'external_refs.external_id',
      'projects.repo',
      eb
        .exists(
          eb
            .selectFrom('changes')
            .select('changes.id')
            .whereRef('changes.work_id', '=', 'works.id')
            .where('changes.linked_by', 'is', null)
            .where('changes.state', 'in', ['open', 'merged']),
        )
        .as('own'),
    ])
    .where('external_refs.entity_type', '=', 'work')
    .where('external_refs.kind', '=', 'work')
    .where('external_refs.connection_id', '=', connectionId)
    .where('external_refs.external_id', 'in', ids)
    .execute();

  // A spec's part has its work, and its pull request is the part's: nothing of it is imported.
  const parts = await db
    .selectFrom('external_refs')
    .select('external_id')
    .where('entity_type', '=', 'task')
    .where('kind', '=', 'work')
    .where('connection_id', '=', connectionId)
    .where('external_id', 'in', ids)
    .execute();

  return new Map([
    ...parts.map((p): [string, KnownWork] => [p.external_id, { repo: null, own: true }]),
    ...rows.map((r): [string, KnownWork] => [r.external_id, { repo: r.repo, own: Boolean(r.own) }]),
  ]);
}
