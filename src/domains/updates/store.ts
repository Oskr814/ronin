import { join } from 'node:path';
import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { onStore } from '@platform/store/backend.js';
import { readJson, withJson } from '@platform/fs/atomic-json.js';

// Novedades (#462): what each release brought, written for the people of
// the portal by the write-update run (write.ts), and shown in the portal
// once its deploy is live. In Postgres with DATABASE_URL (table
// portal_updates), else in <PORTAL_DATA_DIR>/updates.json.

// Where an item goes on its page, as the old changelog had them.
export type UpdateSection = 'nuevo' | 'correcciones' | 'otros';
export const SECTIONS: UpdateSection[] = ['nuevo', 'correcciones', 'otros'];

export interface UpdateItem {
  title: string;
  text: string;
  // The portal app it's in: its badge, and who hears of it.
  app: string;
  // The PR it came from, if one: what marks a person's request as theirs.
  pr: number | null;
  // Absent in an entry written before the old changelog's format: 'nuevo'.
  section?: UpdateSection;
  // Its screenshots, downloaded from the PR into ronin's data dir: the
  // files' names (updateMediaDir). Absent: none.
  images?: string[];
}

export interface UpdateEntry {
  repo: string;
  tag: string;
  // Being written, written, or the run couldn't (its people still hear of
  // the update, without the summary).
  state: 'writing' | 'ready' | 'failed';
  // How many times it was tried: a failed one is tried once more.
  attempts: number;
  // The update's headline and a paragraph about it, as the old changelog
  // had them: its card in the list, the top of its page and the email.
  // Absent in an entry written before that format (v1.13.119).
  title?: string;
  description?: string;
  // Before the old changelog's format: a few lines per app.
  summaries?: Record<string, string>;
  items: UpdateItem[];
  // The issues each PR names ("Closes #N", "Parte de #N"): a big request's
  // item is theirs through its issue.
  prIssues: Record<string, number[]>;
  createdAt: string;
  writtenAt?: string;
  error?: string;
}

// Where an update's screenshots are kept: ronin's data dir, served by the
// portal behind its session (routes-updates.ts).
export const updateMediaDir = (repo: string, tag: string) =>
  join(config.portal.dataDir, 'updates-media', repo.toLowerCase().replace(/[^a-z0-9]+/g, '-'), tag.replace(/[^A-Za-z0-9._-]+/g, '-'));

// A failed entry is written again once.
export const MAX_ATTEMPTS = 2;

interface UpdatesFile {
  updates: UpdateEntry[];
}

const path = () => join(config.portal.dataDir, 'updates.json');
const empty = (): UpdatesFile => ({ updates: [] });

export function getUpdate(repo: string, tag: string): Promise<UpdateEntry | undefined> {
  return onStore({
    db: async (db) => {
      const row = await db.selectFrom('portal_updates').select('data').where('repo', '=', repo).where('tag', '=', tag).executeTakeFirst();
      return row ? (row.data as UpdateEntry) : undefined;
    },
    files: async () => (await readJson(path(), empty)).updates.find((u) => u.repo === repo && u.tag === tag),
  });
}

export function listUpdates(repos?: string[]): Promise<UpdateEntry[]> {
  return onStore({
    db: async (db) => {
      let query = db.selectFrom('portal_updates').select('data');
      if (repos) query = repos.length ? query.where('repo', 'in', repos) : query.where(sql<boolean>`false`);
      return (await query.execute()).map((r) => r.data as UpdateEntry);
    },
    files: async () => (await readJson(path(), empty)).updates.filter((u) => !repos || repos.includes(u.repo)),
  });
}

// Takes the right to write it: a new one, or one that failed and has tries
// left. Null when someone else is writing it, it's written, or it ran out
// of tries — two ticks never write the same entry.
export function claimWriting(repo: string, tag: string, now = new Date()): Promise<UpdateEntry | null> {
  const take = (current: UpdateEntry | undefined): UpdateEntry | null => {
    if (current && (current.state !== 'failed' || current.attempts >= MAX_ATTEMPTS)) return null;
    return { repo, tag, state: 'writing', attempts: (current?.attempts ?? 0) + 1, items: [], prIssues: {}, createdAt: current?.createdAt ?? now.toISOString() };
  };
  return onStore({
    db: (db) => db.transaction().execute(async (trx) => {
      const row = await trx.selectFrom('portal_updates').select('data').where('repo', '=', repo).where('tag', '=', tag).forUpdate().executeTakeFirst();
      const next = take(row?.data as UpdateEntry | undefined);
      if (!next) return null;
      await trx.insertInto('portal_updates').values({ repo, tag, data: JSON.stringify(next) })
        .onConflict((oc) => oc.columns(['repo', 'tag']).doUpdateSet({ data: JSON.stringify(next), updated_at: sql<string>`now()` }))
        .execute();
      return next;
    }),
    files: () => withJson(path(), empty, (file) => {
      const at = file.updates.findIndex((u) => u.repo === repo && u.tag === tag);
      const next = take(at >= 0 ? file.updates[at] : undefined);
      if (!next) return null;
      if (at >= 0) file.updates[at] = next;
      else file.updates.push(next);
      return next;
    }),
  });
}

// Writes it as it is now (the run's result).
export function saveUpdate(entry: UpdateEntry): Promise<void> {
  return onStore({
    db: async (db) => {
      await db.insertInto('portal_updates').values({ repo: entry.repo, tag: entry.tag, data: JSON.stringify(entry) })
        .onConflict((oc) => oc.columns(['repo', 'tag']).doUpdateSet({ data: JSON.stringify(entry), updated_at: sql<string>`now()` }))
        .execute();
    },
    files: () => withJson(path(), empty, (file) => {
      const at = file.updates.findIndex((u) => u.repo === entry.repo && u.tag === entry.tag);
      if (at >= 0) file.updates[at] = entry;
      else file.updates.push(entry);
    }),
  });
}
