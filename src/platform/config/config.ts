import { TIER_DEFAULTS, tierOf } from './tiers.js';
import { join, resolve } from 'node:path';
import { assertTimezone } from './timezone.js';
import { currentRepo } from '../agents/repo-context.js';
import { applySettings } from './settings.js';
import { readSettings } from './settings-store.js';
import { personalIdentity } from './personal.js';
import { settingsFrom } from './install.js';

const logins = (value: string | undefined) =>
  (value ?? '')
    .split(',')
    .map((u) => u.trim().toLowerCase())
    .filter(Boolean);

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

// What the installation reaches and how it works (#617): its preset and
// each setting (install.ts).
const install = settingsFrom();
const mode = install.preset;
// With the dev's own account (#503), what the server asks for is derived:
// the login from the dev's token, the session secret made once (personal.ts).
const personal = install.ownAccount
  ? await personalIdentity({ token: requireEnv('RONIN_GITHUB_TOKEN'), dataDir: resolve(process.env.RONIN_DATA_DIR || '.') })
  : null;

// Required on a server; with one person on their machine, empty when unset.
const serverEnv = (name: string): string => (install.people === 'one' ? (process.env[name] ?? '') : requireEnv(name));

export const config = {
  // The preset it was installed with, personal or team: what reads it
  // reads one of the settings below instead (#617).
  mode,
  // What the installation reaches and how it works (#617, install.ts).
  install,
  // Fine-grained PAT de la cuenta de GitHub dedicada `ronin`, invitada como
  // colaboradora en cada repo de repos.json — reemplaza al GitHub App (ver
  // docs/superpowers/specs/2026-08-19-multi-repo-pat-auth-design.md). Token
  // estático: a diferencia del installation token que reemplaza, no hay
  // nada que refrescar ni cachear.
  // With ronin's GitHub App (#610) there's none in .env: the code
  // connection's installation token is set at startup (bootCredentials).
  githubToken: process.env.RONIN_GITHUB_TOKEN ?? '',
  // What opens the integrations' credentials, sealed in the database (#501,
  // platform/integrations/registry/credentials.ts): the only one that stays
  // in .env. Losing it is connecting everything again. At startup, the
  // GitHub token of the code connection replaces githubToken (bootCredentials).
  connectionsKey: process.env.RONIN_CONNECTIONS_KEY ?? '',
  // Username real de esa cuenta (sin sufijo "[bot]", no es un App). Usado
  // para detectar @menciones dirigidas al agente (mentions.ts). In personal
  // mode the token is the dev's, and so is the login.
  // With ronin's GitHub App (#610), its bot (`<slug>[bot]`), set at startup.
  githubLogin: personal?.login ?? process.env.RONIN_GITHUB_LOGIN ?? '',
  // ronin's GitHub App, only for the agents' read-only token (#257,
  // github/read-token.ts): its id and the path of its private key. Both
  // empty means no App, and agents read with githubToken.
  // Where the users agents run as go (#257, agents/agent-user.ts): one per
  // run, or per checkout that outlives one, leased with a uid above this
  // one. Set in the image; unset, agents run as ronin's own user.
  agentUidBase: process.env.RONIN_AGENT_UID_BASE ? Number(process.env.RONIN_AGENT_UID_BASE) : null,
  agentHomeBase: process.env.RONIN_AGENT_HOME_BASE || '/home',
  // Their leases: in ronin's data, which the API and the runner share and
  // agents can't read.
  agentLeasesDir: resolve(process.env.RONIN_DATA_DIR || '.', 'agent-leases'),
  // What the team attaches to a spec's conversation (#772): in ronin's
  // data, which the API (that receives it) and the runner (whose agent
  // reads it) share.
  specAttachmentsDir: resolve(process.env.RONIN_DATA_DIR || '.', 'spec-attachments'),
  // The Claude config of each run as an agent's user (claude/run-config.ts):
  // made empty for the run, its user's while it lasts, gone when it ends.
  // Next to the agents' homes, in a directory of root's that only root
  // lists: outside every checkout, and where an agent can't make one first.
  claudeRunsDir: process.env.RONIN_CLAUDE_RUNS_DIR || `${process.env.RONIN_AGENT_HOME_BASE || '/home'}/.ronin-claude-runs`,
  githubApp: {
    appId: process.env.RONIN_GITHUB_APP_ID ?? '',
    privateKeyPath: process.env.RONIN_GITHUB_APP_KEY_PATH ?? '',
    // With the App as the code connection (#610): its bot's login and the
    // secret its webhooks are signed with, set at startup from the
    // connection (registry/boot.ts).
    login: '',
    webhookSecret: '',
  },
  // Ref every new task branch is created from. Defaults to the
  // remote-tracking origin/main (kept fresh by a `git fetch` before each
  // new worktree branch — see worktree.ts) rather than the local `main`
  // branch, since nothing here ever checks out or updates local main
  // directly. Overridable (e.g. a dry run against a throwaway base ref)
  // without needing a code change every time.
  worktreeBaseRef: process.env.WORKTREE_BASE_REF ?? 'origin/main',
  // claude -p runs unattended (nobody to answer permission prompts), and
  // bypassPermissions was chosen deliberately over a curated allowlist —
  // see docs/DESIGN.md §7.1. Containment relies on every task running
  // inside its own disposable git worktree, never the main checkout.
  agentTaskTimeoutMs: Number(process.env.AGENT_TASK_TIMEOUT_MINUTES ?? 30) * 60_000,
  // The whole run of one webhook event's handler (apps/api/webhooks/
  // handler.ts): waiting for its turn and a slot, and every agent its flows
  // start. Past it, the handler ends itself and the agent it's running.
  // Restarting the server no longer stops handlers (KillMode=process), so
  // this is what keeps one stuck on something other than an agent (a `gh`
  // that never answers) from staying forever.
  eventHandlerTimeoutMs: Number(process.env.EVENT_HANDLER_TIMEOUT_MINUTES ?? 120) * 60_000,
  // Binario invocado para las corridas headless. Defaults to plain `claude`;
  // only change this if a genuinely different binary/wrapper script is used.
  claudeCommand: process.env.CLAUDE_COMMAND ?? 'claude',
  // Model and effort of every headless run, passed as --model/--effort. Set
  // here, not left to CLAUDE_CONFIG_DIR's settings.json: that file is shared
  // with interactive sessions, and a /model there saves itself as the
  // default — one did on 2026-10-11 and silently moved every agent to Sonnet
  // with medium effort, which made the review orchestrator skip its workers.
  // Empty means "whatever the Claude config says".
  agentModel: process.env.AGENT_MODEL ?? 'opus',
  agentEffort: process.env.AGENT_EFFORT ?? 'high',
  // Default global de CLAUDE_CONFIG_DIR — una entrada de repos.json puede
  // pisarlo por repo con su propio claudeConfigDir (ver repo-context.ts);
  // esto es lo que se usa cuando esa entrada no trae el suyo. Empty means
  // "use whatever's ambient".
  claudeConfigDir: process.env.CLAUDE_CONFIG_DIR ?? '',
  // Where a spec PR brings its .md files in the product repo (#219), fixed:
  // write-spec writes under specs/, and a spec PR is read from here.
  specDir: 'docs/ronin',
  // Required on a server, not optional: per docs/BLOCKING.md, every blocker
  // always includes an email — a missing value here used to fail lazily, mid
  // incident, inside notifier.ts's transport()/notifyBlocker instead of at
  // startup where a human would actually notice it. In personal mode the dev
  // sees blockers in the dashboard; without these, no email goes out.
  gmailUser: serverEnv('GMAIL_USER'),
  gmailAppPassword: serverEnv('GMAIL_APP_PASSWORD'),
  notifyTo: serverEnv('NOTIFY_TO'),
  e2eRetryLimit: Number(process.env.E2E_RETRY_LIMIT ?? 2),
  // fix-e2e runs on failures that keep changing (progress, per
  // failure-signature.ts) still stop here — see docs/BLOCKING.md.
  e2eAttemptHardLimit: Number(process.env.E2E_ATTEMPT_HARD_LIMIT ?? 5),
  checksPendingRetryLimit: Number(process.env.CHECKS_PENDING_RETRY_LIMIT ?? 60),
  sliceAttemptLimit: Number(process.env.SLICE_ATTEMPT_LIMIT ?? 3),
  retargetRetryLimit: Number(process.env.RETARGET_RETRY_LIMIT ?? 3),
  issueErrorRetryLimit: Number(process.env.ISSUE_ERROR_RETRY_LIMIT ?? 3),
  // How many jobs tick() runs at once *within one active repo* — see
  // repo-context.ts and tick.ts's outer loop for why this stays per-repo, not
  // global-across-repos. Every flow shares one job pool (tick.ts's runJobs),
  // so this bounds issues, external reviews, /spikes and entries in Novedades
  // together.
  // How often the scheduler queues the tick (apps/api/jobs/scheduler.ts), counted
  // from the hour. Only with DATABASE_URL: without it, cron decides.
  tickIntervalMinutes: Number(process.env.TICK_INTERVAL_MINUTES ?? 30),
  tickConcurrency: Number(process.env.TICK_CONCURRENCY ?? 3),
  // How much of Docker's build cache the scheduler keeps on ronin's own
  // Docker (apps/api/jobs/disk.ts, #730): enough for an app's next preview to
  // build from cache, without letting it grow unbounded.
  dockerBuildCacheGb: Number(process.env.DOCKER_BUILD_CACHE_GB ?? 5),
  // Of those, how many external reviews at once: each one is an orchestrator
  // plus its workers, and three at once exhausted the account's session
  // limit (docs/DESIGN.md §4.1).
  externalReviewConcurrency: Number(process.env.EXTERNAL_REVIEW_CONCURRENCY ?? 2),
  // Exploration (docs/DESIGN.md §11): how many functions one run tests, and
  // how much of what it finds gets published — findings most severe first,
  // ideas never in a finding's place. Their screenshots go to the product
  // repo's evidence branch unless EXPLORE_PUBLISH_EVIDENCE=false.
  exploreFunctionsPerRun: Number(process.env.EXPLORE_FUNCTIONS_PER_RUN ?? 3),
  exploreFindingsPerRun: Number(process.env.EXPLORE_FINDINGS_PER_RUN ?? 8),
  exploreIdeasPerRun: Number(process.env.EXPLORE_IDEAS_PER_RUN ?? 2),
  explorePublishEvidence: process.env.EXPLORE_PUBLISH_EVIDENCE !== 'false',
  // Exploration's clock (timezone.ts): the night window, a run's date and
  // its week. Logs and the rest of ronin keep the server's time.
  exploreTimezone: assertTimezone(process.env.EXPLORE_TIMEZONE || 'America/Tegucigalpa'),
  // When nightly exploration runs, in EXPLORE_TIMEZONE ("HH:MM-HH:MM",
  // may cross midnight). No new function starts after its end; one already
  // running finishes. The quota it uses is the account's weekly limit too,
  // so it's capped by EXPLORE_FUNCTIONS_PER_NIGHT, not "use everything".
  exploreNightWindow: process.env.EXPLORE_NIGHT_WINDOW ?? '01:00-06:00',
  exploreFunctionsPerNight: Number(process.env.EXPLORE_FUNCTIONS_PER_NIGHT ?? 3),
  // /preview: after the base seeds, an agent prepares the data the PR needs
  // to be tried out (preview.ts). Off = just the app with its seeds.
  previewPrepareData: process.env.PREVIEW_PREPARE_DATA !== 'false',
  // Tailnet ports previews are published on — what a tailnet policy can open
  // to someone outside without opening anything else. Outside the kernel's
  // ephemeral range (32768-60999 on Linux), where Docker and the slices'
  // Postgres land: one of those could otherwise fall inside it.
  previewPortRange: process.env.PREVIEW_PORT_RANGE || '20000-20999',
  // The socket of the Tailscale node previews are published on, a node of
  // their own apart from the dashboard's (compose.yml's tailscale-previews):
  // a preview runs a PR's code, and on the dashboard's host it would get the
  // browser's cookies for it. Empty, the machine's own node, the dashboard's
  // (a runner installed by hand): it works, but it's the less safe setup.
  previewsTailscaleSocket: process.env.TAILSCALE_PREVIEWS_SOCKET ?? '',
  previewMaxPerRepo: Number(process.env.PREVIEW_MAX_PER_REPO || 2),
  // A preview nobody took down goes on its own this long after it came up
  // (sweepPreviews). 0 = only on /preview stop or when the PR merges/closes.
  previewTtlMinutes: Number(process.env.PREVIEW_TTL_MINUTES ?? 60),
  // Shared by every repo and worker on this runner: the reservations of
  // public ports and per-app slots (domains/previews/reservations.ts).
  previewReservationsDir: process.env.PREVIEW_RESERVATIONS_DIR || '.preview-reservations',
  // Model for the external review's worker subagents (one per criteria
  // dimension). They only gather candidates; the orchestrating session —
  // whatever model the run's Claude config uses — verifies and decides what
  // gets published, so a cheaper model here costs recall at most, not
  // precision. See docs/DESIGN.md §4.1.
  externalReviewWorkerModel: process.env.EXTERNAL_REVIEW_WORKER_MODEL ?? 'sonnet',
  // A person's GitHub username, e.g. "oskr814" — not a machine hostname.
  // Same RUNNER_ID across every repo in repos.json (confirmed requirement:
  // one operator, not one runner per repo) — see docs/DESIGN.md §1 and §9.
  // In personal mode, the dev's login unless set.
  runnerId: process.env.RUNNER_ID || personal?.login || (install.people === 'one' ? 'local' : requireEnv('RUNNER_ID')),
  // Base path for the per-machine claim/checks-pending cache — namespaced
  // per active repo by local-state.ts, never read directly as a file path
  // here anymore.
  localStatePath: process.env.LOCAL_STATE_PATH ?? '.ronin-state.json',
  // The following three are only read by the ronin server (src/server/) —
  // deliberately not requireEnv'd here so `pnpm tick`/the cron path keeps
  // working for anyone who never sets it up. The server validates
  // webhookSecret itself at startup.
  webhookSecret: process.env.WEBHOOK_SECRET ?? '',
  // The public listener's port, where GitHub's deliveries arrive.
  // WEBHOOK_PORT is its old name, still read when SERVER_PORT isn't set.
  serverPort: Number(process.env.SERVER_PORT ?? process.env.WEBHOOK_PORT ?? 3939),
  // How long to coalesce a burst of webhook deliveries about the same issue
  // or PR (e.g. a review's several inline comments) into a single event
  // handler — see apps/api/webhooks/github.ts's scheduleHandler. Short: whatever
  // lands after the window is coalesced anyway, by handler.ts keeping at
  // most one handler waiting per scope.
  webhookDebounceMs: Number(process.env.WEBHOOK_DEBOUNCE_MS ?? 1000),
  // For the deliveries that come in bursts, check_suite and workflow_run
  // (#370): mostly 5 to 15 s apart, one per workflow.
  webhookBurstDebounceMs: Number(process.env.WEBHOOK_BURST_DEBOUNCE_MS ?? 15000),
  // The dashboard (#65): the web app and the rest of the API, on a second
  // listener that only the tailnet reaches (127.0.0.1, published with
  // `tailscale serve` by scripts/setup-server-service.sh). Off unless the
  // GitHub OAuth App is set: without it the server only takes webhooks.
  dashboard: {
    tailnetPort: Number(process.env.SERVER_TAILNET_PORT ?? 3940),
    // Where people open it, e.g. https://media.<tailnet>.ts.net:8443 — the
    // OAuth callback is built from it.
    // In personal mode, the machine itself (#503), by a name of its own:
    // browsers send ronin.localhost to the machine, and keep its cookies
    // apart from the ones of localhost, where the dev's own servers run.
    url: (process.env.DASHBOARD_URL || (install.people === 'one' ? `http://ronin.localhost:${Number(process.env.SERVER_TAILNET_PORT ?? 3940)}` : '')).replace(
      /\/+$/,
      '',
    ),
    // Where it listens: 127.0.0.1, what `tailscale serve` or, in personal
    // mode, the machine's browser reaches. In a container whose port the
    // host publishes on its own 127.0.0.1, 0.0.0.0.
    listenHost: process.env.DASHBOARD_LISTEN_HOST || '127.0.0.1',
    // Also seals the Claude tokens and the person tokens. In personal mode,
    // the one made once in the data directory unless set.
    sessionSecret: process.env.DASHBOARD_SESSION_SECRET || personal?.sessionSecret || '',
    // Who sees every repo (#106), comma-separated GitHub logins. Unset, no
    // one: being let in (DASHBOARD_ALLOWED_USERS) never makes an admin.
    // In personal mode, the dev is.
    admins: [...new Set([...logins(process.env.DASHBOARD_ADMINS), ...(personal ? [personal.login.toLowerCase()] : [])])] as string[],
    // Optional: only these logins get in at all (admins always do). Empty,
    // anyone who can triage a repo of repos.json on GitHub gets in, and sees
    // just those repos (domains/access/access.ts).
    allowedUsers: logins(process.env.DASHBOARD_ALLOWED_USERS),
    sessionDays: Number(process.env.DASHBOARD_SESSION_DAYS ?? 7),
    // How long a repo's GitHub read is reused (domains/items/github.ts).
    githubTtlSeconds: Number(process.env.DASHBOARD_GITHUB_TTL_SECONDS ?? 60),
  },
  // The request portal (#114): people without GitHub ask for small changes,
  // with their email and a password, on the public listener. Off unless its
  // URL and session secret are set: without them the public listener serves
  // only the webhooks, as before.
  portal: {
    // Where people open it, e.g. https://pedidos.example.com — the
    // links in its emails are built from it, and a POST from any other
    // origin is refused.
    url: (process.env.PORTAL_URL ?? '').replace(/\/+$/, ''),
    sessionSecret: process.env.PORTAL_SESSION_SECRET ?? '',
    sessionDays: Number(process.env.PORTAL_SESSION_DAYS ?? 30),
    // Its accounts and its requests: the source of truth for them, unlike
    // the local state, so it lives apart and is never pruned. Absolute, from
    // where ronin runs: its paths go to agents and to git commands that run
    // in the product repo's checkout.
    dataDir: resolve(process.env.PORTAL_DATA_DIR || 'portal-data'),
    // Requests a person can start per day unless the admin set theirs.
    dailyLimit: Number(process.env.PORTAL_DAILY_LIMIT ?? 5),
    // Of the requests a person approves in a day, how many may go as
    // prioritario: first in the tablero, with its own email. 0: none.
    priorityDailyLimit: Number(process.env.PORTAL_PRIORITY_DAILY_LIMIT ?? 1),
    // A request waiting on the person (#404, domains/portal/expire.ts): a
    // reminder this many hours after ronin's last message, and cancelled
    // after these many.
    remindHours: Number(process.env.PORTAL_REMIND_HOURS ?? 12),
    expireHours: Number(process.env.PORTAL_EXPIRE_HOURS ?? 24),
  },
  // The meetings whose notes the team uploads to the dashboard (#62): the
  // original file, its text and what ronin proposes from it. The only copy,
  // like the portal's, and never in the product repo: meeting notes say
  // more than an issue should.
  meetings: {
    dataDir: resolve(process.env.MEETINGS_DATA_DIR || 'meetings-data'),
  },
  // The deploys ronin published (#158, deploy/): what each release carried
  // (its PRs and portal requests), who published it and how its workflow
  // ended. GitHub has the releases; only this says which requests to tell.
  deploys: {
    dataDir: resolve(process.env.DEPLOYS_DATA_DIR || 'deploys-data'),
  },
  // What the dashboard's Ajustes keep (#174): the values changed there, who
  // the team are (their profile) and the record of every change. The only
  // copy, like the portal's.
  settings: {
    dataDir: resolve(process.env.SETTINGS_DATA_DIR || 'settings-data'),
  },
  // What each app's base seed has (#202), per repo, app and hash of what
  // defines it — see domains/previews/seed-catalog.ts. Never in the product repo: it
  // names the seeded clients and users, and ronin regenerates it on its own.
  seedCatalogs: {
    dataDir: resolve(process.env.SEED_CATALOG_DATA_DIR || 'seed-catalog-data'),
  },
  // What the agents learned about each app (#412), per repo and app — see
  // domains/knowledge/knowledge.ts. ronin's own: it can be deleted, and the
  // agents start again from the code.
  knowledge: {
    dataDir: resolve(process.env.KNOWLEDGE_DATA_DIR || 'knowledge-data'),
  },
  // What the dashboard's Métricas read from GitHub (#222), per repo, kept
  // between reads so each one only asks for what changed; plus the record of
  // every block, which the local state keeps only while it's recent. A cache
  // but the record: losing it costs a full read again and the blocks' reasons.
  metrics: {
    dataDir: resolve(process.env.METRICS_DATA_DIR || 'metrics-data'),
  },
  // Per task type, the model and effort chosen in Ajustes → Workspaces (#174),
  // put in place by applySettings below.
  taskOverrides: {} as Record<string, { model?: string; effort?: string }>,
} as const;

// The values changed in Ajustes win over .env (platform/config/settings.ts). Applied
// here, at load, so every process starts with them; the server applies them
// again after saving one. Read from Postgres when DATABASE_URL is set
// (settings-store.ts), hence the await: every module that imports config
// waits for it.
applySettings(config as unknown as Record<string, unknown>, await readSettings(config.settings.dataDir));

// ronin's token and login on GitHub depend on the repo (#688): each
// workspace configures its own GitHub. In a repo's context, the ones of its
// workspace's connection (platform/integrations/registry/identities.ts, set
// at start by registry/boot.ts); otherwise, and for the repos of the
// default connection, these. Setting them sets the defaults.
type GithubIdentity = { token: string; login: string } | null;
let repoGithubIdentity: () => GithubIdentity = () => null;
export function resolveGithubIdentity(fn: () => GithubIdentity): void {
  repoGithubIdentity = fn;
}
const githubDefaults = { token: config.githubToken, login: config.githubLogin };
Object.defineProperties(config, {
  githubToken: {
    get: () => repoGithubIdentity()?.token || githubDefaults.token,
    set: (value: string) => {
      githubDefaults.token = value;
    },
    enumerable: true,
  },
  githubLogin: {
    get: () => repoGithubIdentity()?.login || githubDefaults.login,
    set: (value: string) => {
      githubDefaults.login = value;
    },
    enumerable: true,
  },
});
// The defaults themselves, whatever the active repo: what the installation's connection holds.
export const defaultGithubToken = () => githubDefaults.token;
export const defaultGithubLogin = () => githubDefaults.login;

// Per task type, the model a run uses when its env var isn't set — anything
// not listed falls back to config.agentModel.
const TASK_MODEL_DEFAULTS: Record<string, string> = {
  // Reading routes and pages into a list: checked by parseDiscoveredFunctions
  // and merged by code, so a mid-size model is enough.
  'explore-inventory': 'sonnet',
  // Classifying a handful of review comments; the supervisor applies them.
  'explore-feedback': 'sonnet',
  // One screenshot of a draft change on the running app.
  'explore-redo-after': 'sonnet',
  // Reading a PR and its seeds, then a few API calls or inserts, checked by
  // reading them back.
  'prepare-preview-data': 'sonnet',
  // Reading the base seed once per hash into a catalog every later preview
  // trusts: it has to get the cases right.
  'preview-seed-catalog': 'sonnet',
  // A yes/no on a preview's new commits, before paying for the run above.
  'preview-data-delta': 'haiku',
  // The portal interview's answers, read against the analysis already made
  // (#225): no code to read, and the person is waiting on the page.
  'portal-interview': 'sonnet',
  // One question about a part already explained (#479): someone waits on the page.
  'present-answer': 'sonnet',
};

// The effort a task type runs with when nothing more specific says.
const TASK_EFFORT_DEFAULTS: Record<string, string> = {
  'portal-interview': 'low',
  // A few queries and API calls following the PR's testing steps: with high
  // effort each of its ~16 turns took ~3.6 s, and the preview waits on them.
  'prepare-preview-data': 'medium',
};

function taskEnv(prefix: string, taskType: string): string | undefined {
  return process.env[`${prefix}_${taskType.toUpperCase().replace(/-/g, '_')}`];
}

// Most specific first: the active repo's own per-task value (its `agent`
// block in repos.json, for an account with tighter limits), then the one
// chosen in Ajustes → Workspaces (#174), then AGENT_MODEL_<TASK_TYPE> /
// AGENT_EFFORT_<TASK_TYPE> (e.g. AGENT_MODEL_WRITE_UPDATE=haiku), then the
// workspace's choice for the task's level (#739), then TASK_MODEL_DEFAULTS
// and the level's default, then the repo's default, then the global one. Empty
// means "whatever the Claude config says" at every level.
// How many agent tasks run at once in the active repo: its own
// `concurrency` in repos.json, or TICK_CONCURRENCY.
export function concurrencyFor(): number {
  return currentRepo()?.concurrency ?? config.tickConcurrency;
}

// The workspace's choice for the task's level (#739): above the code's
// defaults, which before it the workspace's general model never beat.
const tierChoice = (taskType: string) => {
  const tier = tierOf(taskType);

  return tier === 'deep' ? undefined : currentRepo()?.agent?.tiers?.[tier];
};

export function agentModelFor(taskType: string): string {
  return (
    currentRepo()?.agent?.models?.[taskType] ??
    config.taskOverrides[taskType]?.model ??
    taskEnv('AGENT_MODEL', taskType) ??
    tierChoice(taskType)?.model ??
    TASK_MODEL_DEFAULTS[taskType] ??
    TIER_DEFAULTS[tierOf(taskType)].model ??
    defaultAgentModel()
  );
}

export function agentEffortFor(taskType: string): string {
  return (
    currentRepo()?.agent?.efforts?.[taskType] ??
    config.taskOverrides[taskType]?.effort ??
    taskEnv('AGENT_EFFORT', taskType) ??
    tierChoice(taskType)?.effort ??
    TASK_EFFORT_DEFAULTS[taskType] ??
    TIER_DEFAULTS[tierOf(taskType)].effort ??
    defaultAgentEffort()
  );
}

// What a task type runs with when nothing more specific says, for Ajustes:
// .env's per-task value, or its own default.
export const taskEnvModel = (taskType: string) => taskEnv('AGENT_MODEL', taskType);
export const taskEnvEffort = (taskType: string) => taskEnv('AGENT_EFFORT', taskType);
export const taskDefaultModel = (taskType: string) => TASK_MODEL_DEFAULTS[taskType];
export const taskDefaultEffort = (taskType: string) => TASK_EFFORT_DEFAULTS[taskType];

export function defaultAgentModel(): string {
  return currentRepo()?.agent?.model ?? config.agentModel;
}

export function defaultAgentEffort(): string {
  return currentRepo()?.agent?.effort ?? config.agentEffort;
}

export function reviewWorkerModel(): string {
  return currentRepo()?.agent?.reviewWorkerModel ?? config.externalReviewWorkerModel;
}

export const LABEL_MANAGED = 'ronin';
export const LABEL_STATES = {
  ready: 'ronin:ready',
  'in-progress': 'ronin:in-progress',
  blocked: 'ronin:blocked',
  done: 'ronin:done',
} as const;

// Applied by discoverAssignedIssues (tick.ts) to every issue picked up via
// direct assignment (as opposed to a spec PR's mirror tracking issue) — lets
// agentTaskFor tell the two apart without depending on a label a human may or
// may not have set. See docs/superpowers/specs/2026-07-28-bug-issue-intake-design.md
// (original design, since generalized from bug-only intake to any assigned issue).
export const LABEL_DIRECT_ISSUE = 'ronin:issue-fix';

// Opt-in: without it, the planner only starts a slice's PR once the issue
// has no open PR at all (sequential). Applied by hand by a human on the
// tracking issue — the runner never adds it itself.
export const LABEL_STACK_PRS = 'ronin:stack-prs';

// On a PR: merge it as soon as it's approved and green — see auto-merge.ts.
// `/auto-merge` puts it on, `/auto-merge off` takes it off, and a human can
// set it by hand; the label itself is the state.
export const LABEL_AUTO_MERGE = 'ronin:auto-merge';

// On an issue opened from the request portal (#114): an approved prototype
// ronin makes, or a request the dev team takes.
export const LABEL_PORTAL = 'ronin:portal';

export type SpecStatus = keyof typeof LABEL_STATES;
