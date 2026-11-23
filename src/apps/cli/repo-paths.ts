import { createDb } from '@platform/db/db.js';
import { reposInDb } from '@platform/config/repos-store.js';

// The repos of the database (#662), each as `owner/name<TAB>path`: what
// docker/entrypoint.sh clones at the start, and what scripts/init-labels.sh
// and scripts/init-webhooks.sh go through. Nothing to say is not an error:
// a new installation has no repos until they're added in Ajustes.
//   node dist/apps/cli/repo-paths.js

type Entry = { productRepo?: unknown; productRepoPath?: unknown };

async function fromDb(): Promise<Entry[]> {
  if (!process.env.DATABASE_URL) {
    console.error('ronin: falta DATABASE_URL: los repositorios están en la base');
    process.exitCode = 1;
    return [];
  }
  const db = createDb(process.env.DATABASE_URL);
  try {
    return (await reposInDb(db)) ?? [];
  } catch {
    // A base that isn't there yet (its first start) or not migrated: nothing to clone.
    return [];
  } finally {
    await db.destroy();
  }
}

const seen = new Set<string>();
for (const e of await fromDb()) {
  if (typeof e.productRepo !== 'string' || typeof e.productRepoPath !== 'string' || seen.has(e.productRepo)) continue;
  seen.add(e.productRepo);
  console.log(`${e.productRepo}\t${e.productRepoPath}`);
}
