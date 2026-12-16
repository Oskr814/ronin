import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { accountName } from '@platform/claude/claude-usage.js';
import { setClaudeAccountToken } from '@platform/claude/claude-tokens.js';
import { setGithubToken, workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import { prepareInstallation } from '@domains/model/installation.js';
import { addRepo, createWorkspace } from '@domains/workspaces/workspaces.js';
import { useClaudeAgent, useGithubIssues } from '@domains/workspaces/connections.js';
import { createUser, findUserByEmail, issueLink, redeemLink } from '@domains/access/accounts.js';
import { hashPassword } from '@domains/access/password.js';
import { readMember, withMember } from '@domains/access/team-store.js';
import { DEMO_LOGIN, SeedError, type DemoSeed } from './world.js';

// The demo's ronin (#1018), in the database after migrate and before the
// server starts: what someone would set up by hand in Ajustes. Its
// installation's connections (what the API makes when it starts), the
// workspace with the simulator's GitHub for its code and its issues, the
// repo, the scripted Claude as its agent, and the two accounts that enter
// the dashboard. Each step with the domain's own function, as Ajustes does.

export const DEMO_WORKSPACE = { slug: 'northwind', name: 'Northwind' };
export const DEMO_CLAUDE_TOKEN = 'sk-ant-oat-demo';

export const DEMO_ACCOUNTS = [
  { login: 'demo-admin', email: 'persona@gmail.com', name: 'Administrador de la demo', password: 'demo-admin-1234', role: 'admin' },
  { login: 'demo-lectura', email: 'lectura@gmail.com', name: 'Lectura de la demo', password: 'demo-lectura-1234', role: 'lectura' },
] as const;

const BY = 'demo-seed';

export async function seedRonin(db: Db, seed: DemoSeed, opts: { githubToken?: string; log?: (line: string) => void } = {}): Promise<void> {
  const token = (opts.githubToken ?? process.env.RONIN_DEMO_TOKEN ?? '').trim();
  const log = opts.log ?? (() => {});
  if (!token) throw new SeedError('Falta RONIN_DEMO_TOKEN: es el token de ronin-demo en el simulador.');

  // The accounts are the last step: with them, the rest is there. Without
  // them, a run stopped halfway, which isn't finished on top of what it left.
  if (await workspaceBySlug(db, DEMO_WORKSPACE.slug)) {
    if (!(await accountsReady(db)))
      throw new SeedError(
        `La base quedó sembrada a medias (el workspace ${DEMO_WORKSPACE.slug} sin sus cuentas): hay que empezar de cero, con scripts/demo.sh down y up.`,
      );

    log(`La base ya tiene la demo sembrada (el workspace ${DEMO_WORKSPACE.slug} y sus cuentas): no se vuelve a sembrar.`);
    return;
  }

  await prepareInstallation(db);
  const account = accountName(config.claudeConfigDir);
  await createWorkspace(db, DEMO_WORKSPACE, BY, { defaultAgent: account });
  const workspace = (await workspaceBySlug(db, DEMO_WORKSPACE.slug))!;
  log(`Workspace ${DEMO_WORKSPACE.slug} creado.`);

  await setGithubToken(db, workspace.code_connection_id!, token, config.connectionsKey, BY, DEMO_LOGIN);
  await useGithubIssues(db, BY, DEMO_WORKSPACE.slug);
  log(`GitHub conectado como ${DEMO_LOGIN}, con sus issues.`);

  const reposDir = (process.env.RONIN_REPOS_DIR || '/repos').replace(/\/+$/, '');
  await addRepo(db, seed.repo.fullName, DEMO_WORKSPACE.slug, `${reposDir}/${seed.repo.fullName}/repo`, BY);
  log(`Repositorio ${seed.repo.fullName} agregado.`);

  await useClaudeAgent(db, BY, DEMO_WORKSPACE.slug, account);
  await setClaudeAccountToken(account, DEMO_CLAUDE_TOKEN, BY);
  log(`Claude (${account}) conectado como agente.`);

  for (const who of DEMO_ACCOUNTS) {
    await giveAccount(db, who);
    log(`Cuenta ${who.login} (${who.email}) creada.`);
  }
}

async function accountsReady(db: Db): Promise<boolean> {
  for (const who of DEMO_ACCOUNTS) {
    const user = await findUserByEmail(who.email);
    if (!user?.passwordHash || user.login !== who.login || !(await readMember(who.login, db))) return false;
  }

  return true;
}

// The account with its password already set (the link that would go by
// email, used here), and its place in the team: an admin, or a member with
// a role in the workspace.
async function giveAccount(db: Db, who: (typeof DEMO_ACCOUNTS)[number]): Promise<void> {
  const user = (await findUserByEmail(who.email)) ?? (await createUser({ email: who.email, name: who.name, login: who.login, grants: [], createdBy: BY }));
  const { token } = await issueLink(user.id, 'invite');

  if (!(await redeemLink(token, await hashPassword(who.password)))) throw new SeedError(`No se pudo poner la contraseña de ${who.login}.`);
  await withMember(
    who.login,
    (member) => {
      member.name = who.name;
      member.email = who.email;
      member.addedBy = BY;
      if (who.role === 'admin') member.role = 'admin';
      else member.workspaces = { [DEMO_WORKSPACE.slug]: { role: who.role } };
    },
    { create: true, db },
  );
}
