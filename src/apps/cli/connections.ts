// `pnpm connections` (#501): the workspace's integrations by role, from the
// terminal — what Ajustes → Workspaces shows. In the image,
// `node dist/apps/cli/connections.js …`.
//
//   pnpm connections                     what's connected, and what ronin still needs to work
//   pnpm connections use-github-issues   the workspace's issues on GitHub Issues, by hand
//   pnpm connections use-linear          the workspace's issues on the Linear team it chose
//   pnpm connections use-jira            the workspace's issues on the JIRA project it chose
//   pnpm connections set-github-token    the code connection's token, from stdin, sealed
//   pnpm connections set-github-app      ronin's GitHub App as the code connection (#610):
//                                        --app-id, --slug, --installation, --key-file
//                                        (its private key) and, from stdin, the secret its
//                                        webhooks are signed with (may be empty)
//   pnpm connections use-codex           a Codex account as the workspace's agent (#921):
//                                        --account <name> and, optionally, --codex-home
//                                        <dir>, where its `codex login` is (CODEX_HOME's
//                                        or ~/.codex without it)
//   pnpm connections use-claude          back to a Claude account as its agent: --account <name>
//   pnpm connections signed-in           an agent account signed in again (#921): what waited
//                                        on its login goes on now: --agent codex --account <name>;
//                                        its models are read again, as with use-codex
//   pnpm connections next                the steps left, one per line (exit 3 before
//                                        the first import: there's no workspace yet)
//
// Each of a workspace (#501, workspaces): --workspace <slug>, the default
// without it. `next` without it says the steps of every workspace with repos,
// each with its name when there's more than one.
//
// Never prints a credential: whether there's one, and whether it opens.
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { loginBack } from '@platform/agents/agent-login.js';
import { agentAccountText } from '@platform/agents/agent-names.js';
import { botLogin, mintInstallationToken } from '@platform/integrations/github/app.js';
import { config } from '@platform/config/config.js';
import { closeDb, getDb } from '@platform/db/db.js';
import {
  connectionRow,
  githubConnection,
  openCredential,
  readinessBySlug,
  setGithubApp,
  setGithubToken,
  workspaceBySlug,
  workspacesReadiness,
} from '@platform/integrations/registry/credentials.js';
import { useClaudeAgent, useCodexAgent, useGithubIssues, useJiraIssues, useLinearIssues } from '@domains/workspaces/connections.js';
import { readModelsOnConnect } from '@domains/workspaces/agent-models.js';
import { nextSteps } from './next-steps.js';
import { install } from '@platform/config/reach.js';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    by: { type: 'string' },
    workspace: { type: 'string' },
    'app-id': { type: 'string' },
    slug: { type: 'string' },
    installation: { type: 'string' },
    'key-file': { type: 'string' },
    'bot-id': { type: 'string' },
    account: { type: 'string' },
    agent: { type: 'string' },
    'codex-home': { type: 'string' },
  },
});
const db = getDb();
const key = config.connectionsKey;
const by = values.by ?? process.env.USER ?? 'terminal';
const slug = values.workspace;
// In a personal installation (#503, #617) the steps go with scripts/local.sh.
const personal = install().ownAccount;
if (slug && !(await workspaceBySlug(db, slug))) {
  console.error(`No hay un workspace ${slug}.`);
  process.exit(2);
}
// No workspace is special (#662): with more than one, the commands that act
// on one need it named. `next` goes through all of them.
const command = positionals[0] ?? 'status';
if (!slug && !['next', 'set-github-token', 'set-github-app'].includes(command)) {
  const count = (await db.selectFrom('workspaces').select('slug').limit(2).execute()).length;
  if (count > 1) {
    console.error('Hay más de un workspace: elige uno con --workspace <slug>.');
    process.exit(2);
  }
}

async function hasRepos(workspaceId: string): Promise<boolean> {
  const project = await db.selectFrom('projects').select('id').where('workspace_id', '=', workspaceId).limit(1).executeTakeFirst();
  return Boolean(project);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8').trim();
}

switch (positionals[0]) {
  case undefined:
  case 'status': {
    const workspace = await workspaceBySlug(db, slug);
    const show = async (role: string, id: string | null) => {
      const row = await connectionRow(db, id);
      const credential = row ? (openCredential(row.credential_sealed, key) ? 'credencial guardada' : 'sin credencial') : '';
      console.log(`  ${role.padEnd(8)} ${row ? `${row.name} · ${credential}` : '—'}`);
    };
    console.log(`\nIntegraciones del workspace${workspace ? ` ${workspace.name} (${workspace.slug})` : ''}\n`);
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
    const { ready, missing } = await readinessBySlug(db, key, slug);
    const repos = workspace ? await hasRepos(workspace.id) : false;
    const steps = nextSteps({ workspace: Boolean(workspace), repos, missing, personal, slug: workspace?.slug });
    console.log(ready && repos ? `\n  ${steps[0]}\n` : `\n  ronin no toma trabajo. Falta:\n${steps.map((s) => `  - ${s}`).join('\n')}\n`);
    const others = (await db.selectFrom('workspaces').select(['slug', 'name']).orderBy('id').execute()).filter((w) => w.slug !== workspace?.slug);
    if (others.length) console.log(`  Otros workspaces: ${others.map((w) => `${w.name} (${w.slug})`).join(', ')}. Cada uno, con --workspace <slug>.\n`);
    break;
  }
  case 'next': {
    if (slug) {
      const { missing } = await readinessBySlug(db, key, slug);
      for (const s of nextSteps({ workspace: true, missing, personal, slug })) console.log(s);
      break;
    }
    const all = await workspacesReadiness(db, key);
    if (!all.length) {
      // Only the workspaces with repos are in `all`: one just created isn't.
      const empty = await workspaceBySlug(db, null);
      if (empty) {
        const { missing } = await readinessBySlug(db, key, empty.slug);
        for (const s of nextSteps({ workspace: true, repos: false, missing, personal, slug: empty.slug })) console.log(s);
        process.exitCode = 3;
        break;
      }

      for (const s of nextSteps({ workspace: false, missing: [], personal })) console.log(s);
      process.exitCode = 3;
      break;
    }
    for (const w of all)
      for (const s of nextSteps({ workspace: true, missing: w.missing, personal, slug: w.slug })) console.log(all.length > 1 ? `${w.name}: ${s}` : s);
    break;
  }
  case 'use-github-issues': {
    await useGithubIssues(db, by, slug);
    const workspace = await workspaceBySlug(db, slug);
    console.log(`Listo: los issues del workspace ${workspace?.name ?? ''} son los de GitHub Issues.`);
    break;
  }
  case 'use-linear': {
    await useLinearIssues(db, by, slug);
    const workspace = await workspaceBySlug(db, slug);
    console.log(`Listo: los issues del workspace ${workspace?.name ?? ''} son los de su equipo de Linear.`);
    break;
  }
  case 'use-jira': {
    await useJiraIssues(db, by, slug);
    const workspace = await workspaceBySlug(db, slug);
    console.log(`Listo: los issues del workspace ${workspace?.name ?? ''} son los de su proyecto de JIRA.`);
    break;
  }
  case 'use-codex': {
    if (!values.account) throw new Error('Falta la cuenta: pnpm connections use-codex --account <nombre> [--codex-home <carpeta>]');
    await useCodexAgent(db, by, slug, { account: values.account, codexHome: values['codex-home'] ?? '' });
    // Its models, as when it signs in from Ajustes: without them its selectors offer nothing.
    await readModelsOnConnect('codex', values.account);
    const workspace = await workspaceBySlug(db, slug);
    console.log(`Listo: el agente del workspace ${workspace?.name ?? ''} es la cuenta de Codex ${values.account}.`);
    break;
  }
  case 'signed-in': {
    if (!values.agent || !values.account) throw new Error('Faltan el agente y la cuenta: pnpm connections signed-in --agent codex --account <nombre>');
    await loginBack(values.agent, values.account);
    if (values.agent === 'codex' || values.agent === 'claude') await readModelsOnConnect(values.agent, values.account);

    console.log(`Listo: lo que esperaba la sesión de ${agentAccountText(values.agent, values.account)} sigue ahora.`);
    break;
  }
  case 'use-claude': {
    if (!values.account) throw new Error('Falta la cuenta: pnpm connections use-claude --account <nombre>');
    await useClaudeAgent(db, by, slug, values.account);
    const workspace = await workspaceBySlug(db, slug);
    console.log(`Listo: el agente del workspace ${workspace?.name ?? ''} es la cuenta de Claude ${values.account}.`);
    break;
  }
  case 'set-github-token': {
    const token = await readStdin();
    if (!token) throw new Error('Pasa el token por stdin: … | pnpm connections set-github-token');
    // The installation's GitHub connection, the one the workspaces share for their code.
    const code = await githubConnection(db);
    if (!code) throw new Error('Todavía no hay una conexión de GitHub: ronin la arma al arrancar.');
    await setGithubToken(db, code.id, token, key, by);
    console.log(`Listo: ${code.name} tiene un token nuevo. ronin lo usa dentro de un minuto, sin reiniciar.`);
    break;
  }
  case 'set-github-app': {
    const code = await githubConnection(db);
    if (!code) throw new Error('Todavía no hay una conexión de GitHub: ronin la arma al arrancar.');
    const { 'app-id': appId, slug: appSlug, installation, 'key-file': keyFile, 'bot-id': botId } = values;
    if (!appId || !appSlug || !installation || !keyFile)
      throw new Error('Uso: … | pnpm connections set-github-app --app-id <id> --slug <slug> --installation <id> --key-file <clave.pem> [--bot-id <id>]');
    const privateKey = await readFile(keyFile, 'utf8');
    const webhookSecret = await readStdin();
    const app = { appId, slug: appSlug, installationId: installation, ...(botId ? { botId } : {}) };
    // It has to work before it's saved: a token of the installation, now.
    await mintInstallationToken(app, privateKey);
    await setGithubApp(db, code.id, app, { privateKey, ...(webhookSecret ? { webhookSecret } : {}) }, key, by);
    console.log(
      `Listo: ronin trabaja en GitHub como ${botLogin(appSlug)}, la App ${appSlug}. Lo toma dentro de un minuto; el servidor necesita reiniciarse para los webhooks de la App.`,
    );
    break;
  }
  default:
    console.error('Uso: pnpm connections [status | use-github-issues | use-linear | use-jira | set-github-token | set-github-app | next]');
    process.exit(2);
}

await closeDb();
