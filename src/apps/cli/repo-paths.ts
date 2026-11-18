import { readFile } from 'node:fs/promises';
import { createDb } from '@platform/db/db.js';
import { reposInDb } from '@platform/config/repos-store.js';

// What docker/entrypoint.sh clones at the start (#662): each repo as
// `owner/name<TAB>path`, from the database and from a repos.json the API
// hasn't imported yet (the personal mode's repos, `ronin init`). Without the
// database, from the file alone. Nothing to say is not an error.
//   node dist/apps/cli/repo-paths.js <repos.json>

type Entry = { productRepo?: unknown; productRepoPath?: unknown };

async function fromDb(): Promise<Entry[]> {
  if (!process.env.DATABASE_URL) return [];
  const db = createDb(process.env.DATABASE_URL);
  try {
    return (await reposInDb(db)) ?? [];
  } catch {
    // A base that isn't there yet (its first start) or not migrated: the file says.
    return [];
  } finally {
    await db.destroy();
  }
}

async function fromFile(path: string | undefined): Promise<Entry[]> {
  if (!path) return [];
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    return Array.isArray(parsed) ? (parsed as Entry[]) : [];
  } catch {
    return [];
  }
}

const seen = new Set<string>();
for (const e of [...(await fromDb()), ...(await fromFile(process.argv[2]))]) {
  if (typeof e.productRepo !== 'string' || typeof e.productRepoPath !== 'string' || seen.has(e.productRepo)) continue;
  seen.add(e.productRepo);
  console.log(`${e.productRepo}\t${e.productRepoPath}`);
}
