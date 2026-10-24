import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';

export interface RepoEntry {
  productRepo: string;
  productRepoPath: string;
  claudeConfigDir?: string;
  // Per-repo override for config.worktreeBaseRef (e.g. "origin/odoo-main"
  // for a repo whose default/active branch isn't "main") — same override
  // pattern as claudeConfigDir. Consumers read
  // `activeRepo().worktreeBaseRef ?? config.worktreeBaseRef`.
  worktreeBaseRef?: string;
  // Opt-in: when both of these are set, a new release (webhook event
  // release/released, or the tick reconciliation in changelog.ts) generates
  // an entry in this "owner/repo" changelog repo (e.g. "redmotos/changelog")
  // and pushes it straight to that repo's own main — see changelog.ts.
  // Absent for every repo by default. Both fields travel together: either
  // both are set or neither is (validated in repos.ts).
  changelogRepo?: string;
  // Local clone of changelogRepo, pre-created by a human exactly like
  // productRepoPath — ronin never clones this itself, only fetches/resets it
  // (see changelog.ts's ensureChangelogRepoUpToDate).
  changelogRepoPath?: string;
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
  // Model/effort defaults for the Claude account this entry runs under
  // (claudeConfigDir), for when that account can't afford the global ones —
  // see config.ts's agentModelFor for how they combine with the env vars.
  agent?: AgentDefaults;
  // Linear (#101): the env var holding the workspace's API key, for projects
  // and cycles (platform/linear/linear-api.ts). Absent: nothing is read from Linear.
  // `explorationProject`: app → the Linear project (name or id) the issues
  // its exploration opens go to (platform/linear/linear-assign.ts).
  linear?: { apiKeyEnv: string; explorationProject?: Record<string, string> };
  // The request portal (#114): the apps of ronin.app.json people can ask
  // small changes in, with the name and description they see there, and the
  // name of the repo's owner as the portal shows it ("Red Motos"). Absent:
  // the repo isn't offered in the portal.
  portal?: PortalRepoConfig;
  // Deploys from the dashboard (#158, deploy/): a deploy is a GitHub
  // release ronin publishes, and the repo's own workflow does the rest.
  // Absent: the repo can't be deployed from ronin.
  deploy?: DeployConfig;
  // false: ronin's slice PRs open without ronin:auto-merge, and wait for
  // someone to merge them (domains/commands/auto-merge.ts's labelNewSlicePrs).
  // Absent or true: they merge as soon as a dev approves them and CI is green.
  autoMerge?: boolean;
  // How many agent tasks of this repo run at once (platform/locks/locks.ts's slots):
  // each repo has its own queue, so one with a lot assigned never holds
  // another back. Absent: TICK_CONCURRENCY (Ajustes → Agentes).
  concurrency?: number;
  // An Anthropic Console API key to finish, at API prices, a run the
  // subscription's quota cut halfway (platform/claude/api-fallback.ts, #421):
  // the env var holding it, the model the rest of the run goes on, and the
  // most this repo may spend that way until someone resets it in Ajustes.
  // Absent: a cut run waits for the quota, as before.
  apiFallback?: ApiFallbackConfig;
}

export interface ApiFallbackConfig {
  apiKeyEnv: string;
  model: string;
  maxUsd: number;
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
  // Replace AGENT_MODEL / AGENT_EFFORT for this repo.
  model?: string;
  effort?: string;
  // Per task type ("external-review", "fix-review", …): win over everything,
  // AGENT_MODEL_<TASK_TYPE> included.
  models?: Record<string, string>;
  efforts?: Record<string, string>;
  // Replaces EXTERNAL_REVIEW_WORKER_MODEL (also the self-review subagent).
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
  return storage.run({
    ...entry,
    // Sibling directory to the product repo checkout, not inside it —
    // worktrees come and go per task and should never be mistaken for the
    // main checkout. Same convention config.ts used to derive this
    // globally; WORKTREE_BASE_PATH stays a valid override for every repo.
    worktreeBasePath: process.env.WORKTREE_BASE_PATH || join(entry.productRepoPath, '..', 'ronin-worktrees'),
  }, fn);
}
