import { resolve } from 'node:path';
import { startActionsServer, type ActionsServer } from '@platform/actions/server.js';
import { ActionRefused } from '@platform/actions/catalog.js';
import type { AgentUser } from '@platform/agents/agent-user.js';
import { activeRepo, withActiveRepo } from '@platform/agents/repo-context.js';
import { appStack } from '@domains/runtime/services.js';

// What the companion may run while it edits (#898): `ronin-act app.exec`
// on the stack of the PR's preview, to adjust its data (a record, a flag)
// as someone asks from the chat. Nothing else: no git, no GitHub. The
// preview runs from the PR's workshop, the companion's own checkout, so
// its stack is the one ronin left there; a paused or stopped one refuses
// the command. Its server lives as long as the editing agent.

const ACTIONS_BIN_DIR = resolve('bin');

export interface PreviewActions {
  server: ActionsServer;
  // The agent's environment, to reach it with `ronin-act`.
  env: Record<string, string>;
}

export async function startPreviewActions(pr: number, workshop: { dir: string; user: AgentUser | null }, label: string): Promise<PreviewActions> {
  const repo = activeRepo();
  const app = appStack(workshop.dir, workshop.user);
  const server = await startActionsServer({
    scope: { prNumber: pr, threads: [], triggers: [], allowed: ['app.exec'] },
    label,
    // tone: keep, an answer to the agent.
    checkout: () => Promise.reject(new ActionRefused('sin git: solo los datos de la preview')),
    execute: (action) =>
      withActiveRepo(repo, async () => {
        // tone: keep, an answer to the agent.
        if (action.name !== 'app.exec') throw new ActionRefused('solo app.exec, sobre la preview');

        const { service, command, oneOff, stdin } = action.input;

        return await app.exec(service, command, oneOff, stdin);
      }),
  });

  return { server, env: { PATH: `${ACTIONS_BIN_DIR}:${process.env.PATH ?? ''}`, RONIN_ACTIONS_URL: server.url, RONIN_ACTIONS_TOKEN: server.token } };
}
