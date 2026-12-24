import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { ChangeHarness } from '@platform/integrations/contract-tests/code-change.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { GithubClient } from '../client.js';
import { GithubCode } from '../code.js';
import { startGithubSimulator, type RunningSimulator } from './server.js';

// The code battery's harness against the simulator (#1018): the simulator
// in git mode in a temporary directory, the real adapter with a user's
// token (a service account, ronin-bot) and the world played with the
// simulator's own methods. Each harness lives until stopChangeHarnesses().

const REPO = 'northwind/shoppingcart';

const running: Array<{ gh: RunningSimulator; root: string }> = [];

export async function stopChangeHarnesses(): Promise<void> {
  const all = running.splice(0);

  await Promise.all(all.map(({ gh }) => gh.stop()));
  for (const { root } of all) rmSync(root, { recursive: true, force: true });
}

export async function simulatorChangeHarness(): Promise<ChangeHarness> {
  const root = mkdtempSync(join(tmpdir(), 'ronin-sim-change-'));
  const gh = await startGithubSimulator({ gitRoot: root, autoCheck: null });
  running.push({ gh, root });

  const { sim } = gh;
  const tokens = new Map<string, string>();
  const addUser = (login: string, bypassRules = false): IdentityRef => {
    const { user, token } = sim.addUser(login, { bypassRules });
    tokens.set(String(user.id), token);

    return { id: String(user.id), login };
  };
  const clientOf = (token: string) => new GithubClient({ token, baseUrl: gh.url, now: () => sim.clock.now() });

  // ronin's account may skip the base's rules: overrideRules merges with it.
  const bot = addUser('ronin-bot', true);
  const beto = addUser('beto');
  sim.addRepo(REPO, { files: { 'README.md': '# shoppingcart\n' } });

  const code = await GithubCode.connect({
    connectionId: 'conn-github',
    client: clientOf(tokens.get(bot.id)!),
    profile: 'service_account',
    pageSize: 2,
    now: () => sim.clock.now(),
    clientFor: async (as) => {
      const token = tokens.get(as.id);
      if (!token) throw new IntegrationError('unauthorized', `no hay un token de ${as.login ?? as.id}`);

      return clientOf(token);
    },
  });
  const numberOf = (ref: ExternalRef) => Number(ref.id.split('#')[1]);
  let pushes = 0;

  return {
    integration: code,
    project: { repo: REPO },
    base: 'main',
    person: beto,
    missingRef: { connectionId: code.connectionId, kind: 'change', id: `${REPO}#999` },
    world: {
      push: async (branch, files) => {
        pushes += 1;
        const sha = sim.git!.commit(REPO, branch, files ?? { [`.sim/push-${pushes}`]: `${pushes}\n` }, `Push ${pushes}`);
        sim.syncRefs(REPO);

        return sha;
      },
      issue: async () => sim.createIssue(REPO, { title: 'Una issue', by: 'beto' }).number,
      failCheck: async (ref, name, log) => void sim.failJob(REPO, sim.pull(REPO, numberOf(ref)).pull.headSha, name, log),
      addRun: async (refName, run) => void sim.addRun(REPO, { ...run, refName }),
      tag: async (name, branch) => void sim.tag(REPO, name, branch),
      mergedBy: async (ref) => {
        const by = sim.pull(REPO, numberOf(ref)).pull.mergedBy;

        return by ? { id: String(by.id), login: by.login } : null;
      },
      approve: async (ref, by) => void sim.approve(REPO, numberOf(ref), by.login!),
      requestChanges: async (ref, by) => void sim.requestChanges(REPO, numberOf(ref), by.login!),
      requireApprovals: async (base, count) => sim.protect(REPO, base, { requiredApprovals: count }),
      commentCount: async (ref) => {
        const pull = sim.pull(REPO, numberOf(ref));

        return pull.comments.length + pull.pull.reviewComments.length;
      },
      outsider: async (login) => void sim.addUser(login, { permission: 'none' }),
      changeCount: async (branch) => sim.pullsOf(REPO, branch).length,
      rateLimitNext: async () => sim.rateLimitNext(),
    },
  };
}
