// `pnpm manifest` (#925): the ronin.app.json ronin keeps for a repo that
// can't have its own, from the terminal — what Ajustes → Workspaces → the
// repo → Aplicaciones edits. In the image, `node dist/apps/cli/manifest.js …`.
//
//   pnpm manifest <owner/name> < ronin.app.json   saves it, checked like the repo's
//   pnpm manifest <owner/name> --remove           takes it out
//   pnpm manifest <owner/name>                    prints it
//
// The repo's own ronin.app.json, when it has one, still wins.
import { parseArgs } from 'node:util';
import { loadRepos } from '@platform/config/repos.js';
import { closeDb } from '@platform/db/db.js';
import { editRepo } from '@domains/workspaces/repos.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { remove: { type: 'boolean' }, by: { type: 'string' } } });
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
    const { changed } = (await editRepo(by, repo, { appManifest: text }, entries)) as { changed: number };
    console.log(changed ? `Listo: ${repo} usa este manifiesto mientras el repositorio no tenga el suyo.` : 'Sin cambios.');
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await closeDb();
}
