import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { refreshBranchNames } from '../git/branch-names.js';
import type { Level, LevelMap } from '../config/levels.js';

export interface RepoEntry {
  productRepo: string;
  productRepoPath: string;
  claudeConfigDir?: string;
  // The Codex account its workspace's agent is (#921), when it's one: its
  // name and its CODEX_HOME, where its login is. Without it, Claude's
  // (claudeConfigDir).
  codex?: { account: string; home: string };
  // The agent connection its tasks run with (#1302): its workspace's default
  // one, or the one chosen for a work or a conversation (agent-entry.ts).
  // Absent without a database: ronin's default Claude account.
  agentConnectionId?: string;
  // A Claude account without a folder of its own, by name: a gateway's (#1302).
  claudeAccount?: string;
  // Per-repo override for config.worktreeBaseRef (e.g. "origin/develop"
  // for a repo whose default/active branch isn't "main") — same override
  // pattern as claudeConfigDir. Consumers read
  // `activeRepo().worktreeBaseRef ?? config.worktreeBaseRef`.
  worktreeBaseRef?: string;
  // Apps of this repo's ronin.app.json that ronin explores: in the dashboard's
  // Exploraciones, with Explorar ahora, and every night — see
  // domains/explorations/schedule.ts. Absent: no nightly exploration (/explore still
  // works on demand).
  explore?: string[];
  // Apps of `explore` left out of the nightly exploration (#426): they stay in
  // Exploraciones and are explored on demand only.
  exploreNightlyOff?: string[];
  // Each app's bitácora (#412, #437): the apps whose portal runs leave it
  // out (on by default), and those whose previews use it (off by default).
  // `code`: the runs that change code read and write it, and the repo's own
  // (#442, off by default).
  knowledge?: { portalOff?: string[]; previews?: string[]; code?: boolean };
  // The models its tasks run with (#1137): its workspace's levels and
  // exceptions, with its agent's models. See config.ts's agentModelFor.
  agent?: AgentDefaults;
  // Linear (#101): the env var holding the workspace's API key, for projects
  // and cycles (platform/linear/linear-api.ts). Absent: nothing is read from Linear.
  // `explorationProject`: app → the Linear project (name or id) the issues
  // its exploration opens go to (platform/linear/linear-assign.ts).
  linear?: { apiKeyEnv: string; explorationProject?: Record<string, string> };
  // The request portal (#114): the apps of ronin.app.json people can ask
  // small changes in, with the name and description they see there, and the
  // name of the repo's owner as the portal shows it ("Northwind"). Absent:
  // the repo isn't offered in the portal.
  portal?: PortalRepoConfig;
  // Deploys from the dashboard (#158, deploy/): a deploy is a GitHub
  // release ronin publishes, and the repo's own workflow does the rest.
  // Absent: the repo can't be deployed from ronin.
  deploy?: DeployConfig;
  // false: ronin's slice PRs open without auto-merge, and wait for
  // someone to merge them (domains/develop/auto-merge.ts's labelNewSlicePrs).
  // Absent or true: they merge as soon as a dev approves them and CI is green.
  autoMerge?: boolean;
  // A PR approved in ronin (#658: one's own, in personal mode, which GitHub
  // doesn't let its author approve) merged with --admin, for a repo whose
  // branch protection asks for an approval on GitHub. Off unless true.
  mergeAsAdmin?: boolean;
  // How many agent tasks of this repo run at once (platform/locks/locks.ts's slots):
  // each repo has its own queue, so one with a lot assigned never holds
  // another back. Absent: General's (Ajustes → General).
  concurrency?: number;
  // ronin's own model (#501, docs/INTEGRATIONS.md §8). With a database the
  // import, the model written as ronin goes and the planner are always on
  // (plan B, B2a): `import`, `write` and `decide` are still read, and do
  // nothing. `reflect`: the work's state out from the model to the
  // tracker by the outbox, as its reflection. `commentOrders` decides nothing
  // since #831: no order is read in a comment.
  model?: { import?: boolean; write?: boolean; decide?: boolean | 'shadow'; reflect?: boolean; commentOrders?: boolean };
  // The app manifest ronin keeps for the repo (#925): how to bring each of
  // its apps up. It wins over a ronin.app.json in the repo, which is only
  // where it starts from when ronin has none. ronin's agent writes and
  // repairs it when a preview fails to come up; a person can still edit it
  // in Ajustes. Its earlier versions, newest first, in `history`.
  appManifest?: StoredManifest;
}

// One version of the manifest ronin keeps: its text, who made it (a
// person's login, or `ronin` for its agent), why, in one line, and when.
export interface ManifestVersion {
  text: string;
  by: string;
  at: string;
  why?: string;
}

export interface StoredManifest extends ManifestVersion {
  history?: ManifestVersion[];
}

export interface DeployConfig {
  // The repo deploys pre-releases somewhere (QA): a release can be one.
  prerelease?: boolean;
  // A release can carry only some of the PRs not deployed yet (cherry-picked
  // onto the last release): the repo's workflow deploys whatever commit the
  // tag points to, even one that isn't on its branch.
  selective?: boolean;
  // The portal requests' merged PRs go out on their own, a batch a tick, on
  // a tag of this pattern (domains/deploys/auto.ts, #353). Only with
  // `selective`.
  auto?: { tag: string };
}

export interface PortalRepoConfig {
  name: string;
  apps: Record<string, { name: string; description?: string }>;
  // Who on this repo's team gets its requests: the ones that are theirs now
  // and the PRs waiting for their approval. Absent: NOTIFY_TO.
  notifyTo?: string[];
}

export interface AgentDefaults {
  // The levels of its workspace's agent account (#1137): each one's model and effort.
  levels?: LevelMap;
  // Its workspace's level, and the levels it gives some task types with
  // that agent (null: it took ronin's own away).
  level?: Level;
  tasks?: Record<string, Level | null>;
  // A model outside the levels, chosen when a work was delegated (#1137):
  // every task of the work runs with it, at the model's own effort.
  model?: string;
  // Replaces the reviewers' default model (also the self-review subagent).
  reviewWorkerModel?: string;
}

interface ActiveRepo extends RepoEntry {
  worktreeBasePath: string;
}

// Per async call chain, not a module-level slot: the tick walks its repos
// in sequence, but the dashboard server reads every repo at once
// (Promise.all over repos.json, plus whatever a page asks meanwhile). With
// a shared slot one repo's withActiveRepo overwrote another's halfway, and
// its awaits went on reading the wrong repo (the dashboard lost a preview
// that way, looking for it in the other repo's worktrees).
const storage = new AsyncLocalStorage<ActiveRepo>();

// Null outside an active withActiveRepo call is intentional: anything that
// tries to read repo state outside the loop should crash loudly instead of
// silently reusing a previous repo's context.
// For code that also runs outside the loop (scripts, config defaults) and
// just falls back to the global value there.
export function currentRepo(): ActiveRepo | null {
  return storage.getStore() ?? null;
}

export function activeRepo(): ActiveRepo {
  const current = storage.getStore();
  if (!current) throw new Error('activeRepo() called outside withActiveRepo()');
  return current;
}

export async function withActiveRepo<T>(entry: RepoEntry, fn: () => Promise<T>): Promise<T> {
  // The names its branches have on the repository (#991), if they're old.
  await refreshBranchNames(entry.productRepo);

  return storage.run(
    {
      ...entry,
      // Sibling directory to the product repo checkout, not inside it —
      // worktrees come and go per task and should never be mistaken for the
      // main checkout. Same convention config.ts used to derive this
      // globally; WORKTREE_BASE_PATH stays a valid override for every repo.
      worktreeBasePath: process.env.WORKTREE_BASE_PATH || join(entry.productRepoPath, '..', 'ronin-worktrees'),
    },
    fn,
  );
}
