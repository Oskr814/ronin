// `pnpm manifest` (#925): the app manifest ronin keeps for a repo, from the
// terminal — what Ajustes → Workspaces → the repo → Aplicaciones shows. In
// the image, `node dist/apps/cli/manifest.js …`. ronin's agent keeps it
// on its own; this is the escape hatch.
//
//   pnpm manifest <owner/name> [--why "…"] < ronin.app.json   a new version, checked
//   pnpm manifest <owner/name> --remove                       takes it out
//   pnpm manifest <owner/name>                                prints it
//
// It wins over the repo's own ronin.app.json.
import { parseArgs } from 'node:util';
import { loadRepos } from '@platform/config/repos.js';
import { closeDb } from '@platform/db/db.js';
import { editRepo } from '@domains/workspaces/repos.js';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { remove: { type: 'boolean' }, by: { type: 'string' }, why: { type: 'string' } },
});
const repo = positionals[0];
const by = values.by ?? process.env.USER ?? 'terminal';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);

  return Buffer.concat(chunks).toString('utf8');
}

try {
  if (!repo) throw new Error('Uso: pnpm manifest <owner/name> [< ronin.app.json | --remove]');

  const entries = await loadRepos();
  const entry = entries.find((e) => e.productRepo === repo);
  if (!entry) throw new Error(`${repo} no está entre los repositorios de ronin.`);

  if (values.remove) {
    const { changed } = (await editRepo(by, repo, { appManifest: null }, entries)) as { changed: number };
    console.log(changed ? `Listo: ${repo} ya no tiene un manifiesto guardado en ronin.` : `${repo} no tenía un manifiesto guardado en ronin.`);
  } else if (process.stdin.isTTY) {
    if (entry.appManifest) process.stdout.write(entry.appManifest.text.endsWith('\n') ? entry.appManifest.text : `${entry.appManifest.text}\n`);
    else console.log(`${repo} no tiene un manifiesto guardado en ronin.`);
  } else {
    const text = await readStdin();
    const { changed } = (await editRepo(by, repo, { appManifest: text, ...(values.why ? { why: values.why } : {}) }, entries)) as { changed: number };
    console.log(changed ? `Listo: ${repo} usa este manifiesto en todas sus ramas.` : 'Sin cambios.');
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await closeDb();
}
