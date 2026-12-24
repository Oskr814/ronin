import { withActiveRepo } from '@platform/agents/repo-context.js';
import { claudeAccountToken, claudeGatewayOf } from '@platform/claude/claude-tokens.js';
import { loadRepos } from '@platform/config/repos.js';
import type { Db } from '@platform/db/db.js';
import { runnerGithubToken } from '@platform/integrations/github/runner-token.js';
import { log } from '@platform/logger.js';
import type { RemoteLaunch, RemoteRun, RunCredentials } from '@platform/runners/protocol.js';
import { claimRun, endRun } from '@platform/runners/runs.js';

// A machine's next run, with the credentials it needs and no other (#1340):
// opened here, for that run, and never written anywhere. One that can't be
// opened ends the run as one the runner couldn't start, which goes on in
// the central node.
export async function handOver(db: Db, machine: { id: string; workspaceId: string }): Promise<RemoteRun | null> {
  const next = await claimRun(db, machine);
  if (!next) return null;

  try {
    return { ...next.launch, id: next.id, credentials: await credentialsOf(next.launch) };
  } catch (error) {
    log.error(`${next.launch.label}: no se pudieron abrir las credenciales de la corrida para su runner`, error);
    await endRun(db, machine.id, next.id, { outcome: { kind: 'unable', message: 'no se pudieron abrir sus credenciales.' }, files: [] });

    return null;
  }
}

async function credentialsOf(launch: RemoteLaunch): Promise<RunCredentials> {
  const entry = (await loadRepos()).find((repo) => repo.productRepo === launch.repo);
  if (!entry) throw new Error(`${launch.repo} ya no está en ronin`);

  const github = await withActiveRepo(entry, () => runnerGithubToken(launch.repo));
  const gateway = await claudeGatewayOf(launch.account);
  const token = gateway ? null : await claudeAccountToken(launch.account);
  if (!gateway && !token) throw new Error(`la cuenta de Claude ${launch.account} no tiene token`);

  return { git: github.git, ...(github.agent ? { agentGithub: github.agent } : {}), claude: gateway ? { gateway } : { token: token! } };
}
