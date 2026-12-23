import { resolve } from 'node:path';
import { startActionsServer, type ActionsServer } from '@platform/actions/server.js';
import { ActionRefused, type ActionName } from '@platform/actions/catalog.js';
import { createIssue } from '@platform/actions/executors.js';
import type { AgentUser } from '@platform/agents/agent-user.js';
import { activeRepo, withActiveRepo } from '@platform/agents/repo-context.js';
import { queueLinearAssignment } from '@platform/linear/linear-assign.js';
import { findIssues } from '@platform/integrations/registry/find-issues.js';
import { log } from '@platform/logger.js';
import { delegateRepoIssue } from '@domains/model/tracker-work.js';
import { previewVarsOf } from '@domains/runtime/preview-vars.js';
import { appStack } from '@domains/runtime/services.js';

// What the companion may do with `ronin-act` (#898, #1047): open an issue
// someone asked for in its conversation (`issue.create`), looking first for
// one that's there already (`issue.search`), always; and,
// while it edits, `app.exec` on the stack of the PR's preview, to adjust
// its data (a record, a flag) as someone asks from the chat. Nothing else:
// no git, no comments. The preview runs from the PR's workshop, the
// companion's own checkout, so its stack is the one ronin left there; a
// paused or stopped one refuses the command. Its server lives as long as
// the companion: each agent it brings up binds it (onSpawn).

const ACTIONS_BIN_DIR = resolve('bin');

// How many issues one question or change may open: as many as a run (#458).
export const ISSUES_PER_ASK = 3;

// Who asked what the agent is on now: the footer of an issue it opens.
export interface Asked {
  by: string;
  path: string | null;
  from: number | null;
  to: number | null;
}

export interface CompanionActions {
  server: ActionsServer;
  // The agent's environment, to reach it with `ronin-act`.
  env: Record<string, string>;
  // What the agent works on from now on: a question or a change, or nothing
  // a person asked (a presentation), which opens no issue.
  asking: (asked: Asked | null) => void;
  // From the first change on, the preview's data too.
  allowEditing: () => void;
}

export interface CompanionActionsOptions {
  pr: number;
  workshop: { dir: string; user: AgentUser | null };
  label: string;
  // The issue the PR is for, whose Linear project a new one gets; read
  // only when one is opened.
  fromIssue?: () => Promise<number | undefined>;
}

// Where it came from, written by ronin: the agent can't leave it out.
export function issueFooter(pr: number, asked: Asked): string {
  const lines = asked.from && asked.to ? (asked.from === asked.to ? ` línea ${asked.to}` : ` líneas ${asked.from}–${asked.to}`) : '';
  const where = asked.path ? `, en \`${asked.path}\`${lines}` : '';

  return `---\nSurgió en #${pr}${where}, a pedido de \`${asked.by}\` desde el tablero de ronin.`;
}

export async function startCompanionActions(opts: CompanionActionsOptions): Promise<CompanionActions> {
  const { pr, workshop, label } = opts;
  const repo = activeRepo();
  const app = appStack(workshop.dir, workshop.user, () => withActiveRepo(repo, () => previewVarsOf(pr)));
  const allowed: ActionName[] = ['issue.create', 'issue.search'];
  let asked: Asked | null = null;
  let opened = 0;

  const openIssue = async (input: { title: string; body: string; assignRonin: boolean }) => {
    // tone: keep, an answer to the agent.
    if (!asked) throw new ActionRefused('nadie pidió un issue en lo que estás haciendo');
    // tone: keep, an answer to the agent.
    if (opened >= ISSUES_PER_ASK) throw new ActionRefused(`ya abriste ${opened} issue(s) en este pedido, el máximo: deja el resto redactado en tu respuesta`);

    const issue = await createIssue(`${input.body}\n\n${issueFooter(pr, asked)}`, input.title);
    opened++;
    log.info(`[${label}] abrió el issue #${issue.number}, a pedido de ${asked.by}`);
    // Handed to ronin in the model (#838), which assigns it where it can.
    if (input.assignRonin) await delegateRepoIssue(repo.productRepo, issue.number, { by: asked.by });
    const fromIssue = await opts.fromIssue?.().catch(() => undefined);
    if (fromIssue !== undefined)
      await queueLinearAssignment({ number: issue.number, fromIssue }).catch((error) =>
        log.error(`Linear: no se pudo encolar el proyecto de #${issue.number}`, error),
      );

    return { number: issue.number, url: issue.url };
  };

  const server = await startActionsServer({
    scope: { prNumber: pr, threads: [], triggers: [], allowed, newIssues: { max: ISSUES_PER_ASK } },
    label,
    // tone: keep, an answer to the agent.
    checkout: () => Promise.reject(new ActionRefused('sin git: solo issues y los datos de la preview')),
    execute: (action) =>
      withActiveRepo(repo, async () => {
        if (action.name === 'issue.create') return await openIssue(action.input);
        if (action.name === 'issue.search') return { ...(await findIssues(repo.productRepo, action.input.query)) };
        // tone: keep, an answer to the agent.
        if (action.name !== 'app.exec') throw new ActionRefused('solo issue.create, issue.search y, mientras editas, app.exec sobre la preview');

        const { service, command, oneOff, stdin } = action.input;

        return await app.exec(service, command, oneOff, stdin);
      }),
  });

  return {
    server,
    env: { PATH: `${ACTIONS_BIN_DIR}:${process.env.PATH ?? ''}`, RONIN_ACTIONS_URL: server.url, RONIN_ACTIONS_TOKEN: server.token },
    asking: (next) => {
      asked = next;
      opened = 0;
    },
    allowEditing: () => {
      if (!allowed.includes('app.exec')) allowed.push('app.exec');
    },
  };
}
