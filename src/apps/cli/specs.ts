// `node dist/apps/cli/specs.js migrate`, on the runner (#1141): the specs
// under way when the specs git arrives, moved to it, once. Runs with the API
// up, before the runner takes the specs back; one answering is left as it
// is, and running it again moves it. What it did, one line per spec.
import { closeDb, getDb } from '@platform/db/db.js';
import { loadRepos } from '@platform/config/repos.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { bootCredentials } from '@platform/integrations/registry/boot.js';
import { migrateLegacySpecs } from '@domains/spec/migrate.js';

const [command] = process.argv.slice(2);
if (command !== 'migrate') {
  console.error('Uso: node dist/apps/cli/specs.js migrate');
  process.exit(2);
}

const db = getDb();
let moved = 0;
try {
  // git reaches each repo's origin with its workspace's GitHub, as the runner does.
  await bootCredentials(db);
  for (const entry of await loadRepos()) {
    const done = await withActiveRepo(entry, () => migrateLegacySpecs(db));
    for (const d of done) {
      if ('skipped' in d) console.log(`${d.issue}: no se migró, ${d.skipped}.`);
      else console.log(`${d.issue}: migrado, ${d.files} archivos${d.closedPr ? `; se cerró el pull request #${d.closedPr}` : ''}.`);
      if (!('skipped' in d)) moved++;
    }
  }
  console.log(moved ? `Listo: ${moved} ${moved === 1 ? 'spec migrado' : 'specs migrados'}.` : 'No hay specs en curso por migrar.');
} finally {
  await closeDb();
}
