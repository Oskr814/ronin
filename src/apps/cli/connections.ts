// `pnpm connections` (#501): the workspace's integrations by role, from the
// terminal — what Ajustes → Integraciones shows. In the image,
// `node dist/apps/cli/connections.js …`.
//
//   pnpm connections                     what's connected, and what ronin still needs to work
//   pnpm connections use-github-issues   the workspace's issues on GitHub Issues, by hand
//   pnpm connections set-github-token    the code connection's token, from stdin, sealed
//   pnpm connections next                the steps left, one per line (exit 3 before
//                                        the first import: there's no workspace yet)
//
// Never prints a credential: whether there's one, and whether it opens.
import { parseArgs } from 'node:util';
import { config } from '@platform/config/config.js';
import { closeDb, getDb } from '@platform/db/db.js';
import { connectionRow, openCredential, readiness, setConnectionCredential, workspaceOf } from '@platform/integrations/registry/credentials.js';
import { useGithubIssues } from '@domains/model/connections.js';
import { nextSteps } from './next-steps.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { by: { type: 'string' } } });
const db = getDb();
if (!db) {
  console.error('Hace falta DATABASE_URL: las integraciones viven en la base.');
  process.exit(2);
}
const key = config.connectionsKey;
const by = values.by ?? process.env.USER ?? 'terminal';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8').trim();
}

switch (positionals[0]) {
  case undefined:
  case 'status': {
    const workspace = await workspaceOf(db);
    const show = async (role: string, id: string | null) => {
      const row = await connectionRow(db, id);
      const credential = row ? (openCredential(row.credential_sealed, key) ? 'credencial guardada' : 'sin credencial') : '';
      console.log(`  ${role.padEnd(8)} ${row ? `${row.name} · ${credential}` : '—'}`);
    };
    console.log('\nIntegraciones del workspace\n');
    await show('Código', workspace?.code_connection_id ?? null);
    await show('Issues', workspace?.issues_connection_id ?? null);
    const agents = workspace
      ? await db
          .selectFrom('workspace_agents')
          .innerJoin('connections', 'connections.id', 'workspace_agents.connection_id')
          .select(['connections.name', 'connections.credential_sealed'])
          .where('workspace_agents.workspace_id', '=', workspace.id)
          .execute()
      : [];
    for (const a of agents)
      console.log(`  ${'Agente'.padEnd(8)} ${a.name} · ${openCredential(a.credential_sealed, key) ? 'credencial guardada' : 'sin credencial'}`);
    const { ready, missing } = await readiness(db, key);
    const steps = nextSteps({ workspace: Boolean(workspace), missing, personal: config.mode === 'personal' });
    console.log(ready ? `\n  ${steps[0]}\n` : `\n  ronin no toma trabajo. Falta:\n${steps.map((s) => `  - ${s}`).join('\n')}\n`);
    break;
  }
  case 'next': {
    const workspace = await workspaceOf(db);
    const { missing } = await readiness(db, key);
    for (const s of nextSteps({ workspace: Boolean(workspace), missing, personal: config.mode === 'personal' })) console.log(s);
    if (!workspace) process.exitCode = 3;
    break;
  }
  case 'use-github-issues':
    await useGithubIssues(db, by);
    console.log('Listo: los issues del workspace son los de GitHub Issues.');
    break;
  case 'set-github-token': {
    const token = await readStdin();
    if (!token) throw new Error('Pasá el token por stdin: … | pnpm connections set-github-token');
    const workspace = await workspaceOf(db);
    const code = await connectionRow(db, workspace?.code_connection_id ?? null);
    if (!code || code.integration !== 'github') throw new Error('El workspace todavía no tiene su conexión de GitHub: ronin la arma al importar el modelo.');
    await setConnectionCredential(db, code.id, token, key, by);
    console.log(`Listo: ${code.name} tiene un token nuevo. ronin lo usa dentro de un minuto, sin reiniciar.`);
    break;
  }
  default:
    console.error('Uso: pnpm connections [status | use-github-issues | set-github-token | next]');
    process.exit(2);
}

await closeDb();
