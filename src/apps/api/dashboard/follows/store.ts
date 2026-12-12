import type { Db } from '@platform/db/db.js';

// What a person of the team follows to see to it later (an issue, a pull
// request, a portal request, a project of a tracker, #954): their own
// list, nobody else's.

export const FOLLOW_KINDS = ['issue', 'pr', 'request', 'project'] as const;
export type FollowKind = (typeof FOLLOW_KINDS)[number];

export interface Follow {
  item: string;
  kind: FollowKind;
  repo: string;
  title: string;
  at: string;
}

// The most recently followed first.
export async function listFollows(db: Db, login: string): Promise<Follow[]> {
  const rows = await db.selectFrom('follows').selectAll().where('login', '=', login).orderBy('created_at', 'desc').execute();

  return rows.map((r) => ({ item: r.item, kind: r.kind as FollowKind, repo: r.repo, title: r.title, at: new Date(r.created_at).toISOString() }));
}

// Following it again keeps when it was first followed, with its title as it is now.
export async function follow(db: Db, login: string, entry: Omit<Follow, 'at'>): Promise<void> {
  await db
    .insertInto('follows')
    .values({ login, item: entry.item, kind: entry.kind, repo: entry.repo, title: entry.title })
    .onConflict((oc) => oc.columns(['login', 'item']).doUpdateSet({ title: entry.title }))
    .execute();
}

export async function unfollow(db: Db, login: string, item: string): Promise<void> {
  await db.deleteFrom('follows').where('login', '=', login).where('item', '=', item).execute();
}
