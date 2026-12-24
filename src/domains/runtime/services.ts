import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { host } from '@platform/host/host.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { ActionRefused } from '@platform/actions/catalog.js';
import type { RunApp, RunServices } from '@platform/actions/executors.js';
import type { AgentUser } from '@platform/agents/agent-user.js';
import { manifestIn } from './manifest.js';
import { appCompose, type AppVars } from './app.js';
import { composeServices, inContainer } from './compose-services.js';

export { composeFilesOf, mountCheckout } from './compose-services.js';

// The services an agent's tests need, for a run that has no Docker of its
// own (#257, the services.* actions): ronin runs the repo's compose — the
// one in ronin.app.json, taken from the base branch (or ronin's, #925),
// never the run's checkout, which the agent can edit — with its published ports moved to
// free ones on localhost, and the repo's bind mounts pointed at the run's
// checkout. A project of its own per run, taken down when the run ends.

// The stack of the app a task brought up for its run (#257, app.exec), as
// appUp left it in `dir`: a command in the container of one of its
// services, or in a new one (`oneOff`, `compose run --rm`). `owner`: the
// agent's user, when `dir` is its checkout. `vars`: the ones a person gave
// it, read at each command; what comes back has none of their values.
export function appStack(dir: string, owner: AgentUser | null, vars: () => Promise<AppVars> = async () => ({})): RunApp {
  return {
    async exec(service, command, oneOff, stdin) {
      const stack = await appCompose(dir);
      if (!stack) throw new ActionRefused('la aplicación de esta corrida no tiene un stack de compose');
      if (!stack.services.includes(service)) throw new ActionRefused(`el compose de la aplicación no tiene ${service}; tiene: ${stack.services.join(', ')}`);
      return inContainer([...stack.args, ...(oneOff ? ['run', '--rm', '-T'] : ['exec', '-T']), service], command, {
        cwd: dir,
        checkoutDir: dir,
        owner,
        vars: await vars(),
        ...(stdin !== undefined ? { stdin } : {}),
      });
    },
  };
}

export function runServices(opts: { checkoutDir: string; owner: AgentUser | null }): RunServices {
  const repo = activeRepo();
  const baseDir = join(repo.worktreeBasePath, `services-${randomBytes(4).toString('hex')}`);
  const git = (args: string[]) => host().exec('git', args, { cwd: repo.productRepoPath });

  return composeServices({
    ...opts,
    baseDir,
    prepare: async () => {
      await git(['fetch', 'origin']);
      await git(['worktree', 'add', '--detach', baseDir, repo.worktreeBaseRef ?? config.worktreeBaseRef]);

      return (await manifestIn(baseDir, repo))?.raw ?? null;
    },
    discard: async () => void (await git(['worktree', 'remove', '--force', baseDir])),
  });
}
