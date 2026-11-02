// `pnpm model:import --repo owner/name [--dry-run] [--days N] [--status]`
// (#501, docs/INTEGRATIONS.md §8 step 1): a pass of the import to ronin's
// own model for one repo, now, with what it created, changed and found
// different. The same pass the scheduler queues every hour for the repos
// with `"model": { "import": true }`; this one runs with or without the flag.
//   --dry-run   does it all in a transaction it then rolls back: nothing is saved
//   --days N    how far back the closed issues and PRs are read (30)
//   --status    only says since when the passes find no mismatch
// It only reads GitHub. In the image:
//   docker compose exec runner node dist/apps/cli/model-import.js --repo owner/name --dry-run
import { parseArgs } from 'node:util';
import { closeDb, getDb } from '@platform/db/db.js';
import { DEFAULT_DAYS, importStatus, runModelImport } from '@domains/model/run.js';
import { formatSummary, matchingLine } from '@domains/model/summary.js';

const { values: args } = parseArgs({
  options: {
    repo: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    days: { type: 'string', default: String(DEFAULT_DAYS) },
    status: { type: 'boolean', default: false },
  },
});

const repo = args.repo;
const days = Number(args.days);

if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo) || !Number.isInteger(days) || days < 1) {
  console.error('Uso: pnpm model:import --repo owner/name [--dry-run] [--days N] [--status]');
  process.exit(2);
}

const db = getDb();
if (!db) {
  console.error('Falta DATABASE_URL: el modelo vive en Postgres.');
  process.exit(2);
}

try {
  if (args.status) console.log(`${repo}: ${matchingLine(await importStatus(db, repo))}`);
  else console.log(formatSummary(await runModelImport(db, { repo, dryRun: args['dry-run'], days })));
} catch (error) {
  console.error(`No se pudo importar ${repo}: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
