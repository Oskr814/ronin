import { DEFAULT_LEVEL, levelOfTask, modelOfLevel, type Level } from './levels.js';
import { resolve } from 'node:path';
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
// Where GitHub is (the demo points both at its simulator): the API, and the
// web the links go to. Without the trailing slash, and checked once, here:
// one that isn't an http(s) address stops the start.
function githubAddress(name: string, fallback: string): string {
  const value = (process.env[name] || fallback).replace(/\/+$/, '');
  const url = URL.parse(value);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) throw new Error(`${name} no es una dirección http o https válida: ${value}`);

  return value;
}

const githubApiUrl = githubAddress('RONIN_GITHUB_API_URL', 'https://api.github.com');
const githubWebUrl = githubAddress('RONIN_GITHUB_WEB_URL', 'https://github.com');
const mode = install.preset;
// In a personal installation (#503), what the server asks for is derived:
// who the dev is, and the session secret made once (personal.ts).
const personal = install.ownAccount
  ? await personalIdentity({
      login: process.env.RONIN_OWNER_LOGIN,
      token: process.env.RONIN_GITHUB_TOKEN,
      dataDir: resolve(process.env.RONIN_DATA_DIR || '.'),
      apiUrl: githubApiUrl,
    })
  : null;

// RONIN_MAIL_DIR: the emails go to files in that directory instead of Gmail
// (the demo, development), so the Gmail variables are not required.
const mailDir = process.env.RONIN_MAIL_DIR || null;

// Required on a server; with one person on their machine or a mail dir, empty when unset.
const serverEnv = (name: string): string => (install.people === 'one' || mailDir ? (process.env[name] ?? '') : requireEnv(name));

export const config = {
  // The preset it was installed with, personal or team: what reads it
  // reads one of the settings below instead (#617).
  mode,
  // The published version that runs (#1381); null, an image built on the
  // machine. The scripts write it in .env.
  version: (process.env.RONIN_VERSION ?? '').trim() || null,
  // Where an update is asked for (scripts/updates.sh, #1357), shared with the
  // machine; null without one.
  updatesDir: (process.env.UPDATES_DIR ?? '').trim() || null,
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
  // The person of a personal installation (#1393): who enters the dashboard
  // and administers it, whatever account ronin works with. Empty with a team.
  ownerLogin: personal?.login ?? '',
  // Username real de esa cuenta (sin sufijo "[bot]", no es un App). Usado
  // para detectar @menciones dirigidas al agente (mentions.ts). In personal
  // mode, the dev's until the code connection says whose its credential is.
  // With ronin's GitHub App (#610), its bot (`<slug>[bot]`), set at startup.
  githubLogin: personal?.login ?? process.env.RONIN_GITHUB_LOGIN ?? '',
  // ronin's GitHub App, only for the agents' read-only token (#257,
  // github/read-token.ts), in the workspaces that don't work as an App of
  // their own: its id and the path of its private key. Both empty means no
  // App, and agents read there with githubToken.
  // Where the users agents run as go (#257, agents/agent-user.ts): one per
  // run, or per checkout that outlives one, leased with a uid above this
  // one. Set in the image; unset, agents run as ronin's own user.
  agentUidBase: process.env.RONIN_AGENT_UID_BASE ? Number(process.env.RONIN_AGENT_UID_BASE) : null,
  agentHomeBase: process.env.RONIN_AGENT_HOME_BASE || '/home',
  // Their leases: in ronin's data, which the API and the runner share and
  // agents can't read.
  agentLeasesDir: resolve(process.env.RONIN_DATA_DIR || '.', 'agent-leases'),
  // In ronin's data, which the API and the runner share: what the team
  // attaches to a spec's conversation (#772) and to the chat (#1079), and
  // the specs' files, a git per workspace (#1141, git/spec-repo.ts).
  specAttachmentsDir: resolve(process.env.RONIN_DATA_DIR || '.', 'spec-attachments'),
  chatAttachmentsDir: resolve(process.env.RONIN_DATA_DIR || '.', 'chat-attachments'),
  specsDir: resolve(process.env.RONIN_DATA_DIR || '.', 'specs'),
  // An error's report on its way to being completed (domains/report).
  reportsDir: resolve(process.env.RONIN_DATA_DIR || '.', 'reports'),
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
  agentTaskTimeoutMs: 30 * 60_000,
  // The whole run of one webhook event's handler (apps/api/webhooks/
  // handler.ts): waiting for its turn and a slot, and every agent its flows
  // start. Past it, the handler ends itself and the agent it's running.
  // Restarting the server no longer stops handlers (KillMode=process), so
  // this is what keeps one stuck on something other than an agent (a `gh`
  // that never answers) from staying forever.
  eventHandlerTimeoutMs: 120 * 60_000,
  // Binario invocado para las corridas headless. Defaults to plain `claude`;
  // only change this if a genuinely different binary/wrapper script is used.
  claudeCommand: process.env.CLAUDE_COMMAND ?? 'claude',
  // The Chromium ronin's browsers open: Debian's, in the image (#1381).
  // Without it, the one Playwright downloads (`pnpm browsers:install`).
  chromiumPath: process.env.RONIN_CHROMIUM || undefined,
  // Direcciones de GitHub: la API y la web a la que van los enlaces.
  githubApiUrl,
  githubWebUrl,
  // The same for Codex (#921), when a workspace's agent is a Codex account.
  codexCommand: process.env.CODEX_COMMAND ?? 'codex',
  // Whether a workspace's runners take the runs that only read (#1340).
  // Off until they take the rest: their credentials go to another machine.
  remoteRuns: process.env.RONIN_REMOTE_RUNS === 'on',
  // Model and effort of every headless run, passed as --model/--effort. Set
  // here, not left to CLAUDE_CONFIG_DIR's settings.json: that file is shared
  // with interactive sessions, and a /model there saves itself as the
  // default — one did on 2026-10-11 and silently moved every agent to Sonnet
  // with medium effort, which made the review orchestrator skip its workers.
  // A workspace chooses its own (Ajustes → Workspaces); this is the default.
  // A size (model-size.ts): each agent turns it into its own model.
  agentModel: 'large' as string,
  agentEffort: 'high' as string,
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
  mailDir,
  gmailUser: serverEnv('GMAIL_USER'),
  gmailAppPassword: serverEnv('GMAIL_APP_PASSWORD'),
  notifyTo: serverEnv('NOTIFY_TO'),
  checksPendingRetryLimit: 60,
  retargetRetryLimit: 3,
  issueErrorRetryLimit: 3,
  // How many jobs tick() runs at once *within one active repo* — see
  // repo-context.ts and tick.ts's outer loop for why this stays per-repo, not
  // global-across-repos. Every flow shares one job pool (tick.ts's runJobs),
  // so this bounds issues, external reviews, /spikes and entries in Novedades
  // together.
  // How often the scheduler queues the tick (apps/api/jobs/scheduler.ts), counted
  // from the hour.
  tickIntervalMinutes: 30 as number,
  tickConcurrency: 3 as number,
  // How much of Docker's build cache the scheduler keeps on ronin's own
  // Docker (apps/api/jobs/disk.ts, #730): enough for an app's next preview to
  // build from cache, without letting it grow unbounded.
  dockerBuildCacheGb: Number(process.env.DOCKER_BUILD_CACHE_GB ?? 5),
  // How much disk the PRs' workshops may take, all repos together
  // (platform/agents/workshop.ts, #898): past it, the clones least used go.
  workshopDiskGb: Number(process.env.WORKSHOP_DISK_GB ?? 30),
  // Of those, how many external reviews at once: each one is an orchestrator
  // plus its workers, and three at once exhausted the account's session
  // limit (docs/DESIGN.md §4.1).
  externalReviewConcurrency: 2,
  // Exploration (docs/DESIGN.md §11): how many functions one run tests, and
  // how much of what it finds gets published — findings most severe first,
  // ideas never in a finding's place. Their screenshots go to the product
  // repo's evidence branch.
  exploreFunctionsPerRun: 3,
  exploreFindingsPerRun: 8,
  exploreIdeasPerRun: 2,
  explorePublishEvidence: true,
  // Exploration's clock (timezone.ts): the night window, a run's date and
  // its week. Logs and the rest of ronin keep the server's time.
  exploreTimezone: 'America/Tegucigalpa' as string,
  // When nightly exploration runs, in exploreTimezone ("HH:MM-HH:MM",
  // may cross midnight). No new function starts after its end; one already
  // running finishes. The quota it uses is the account's weekly limit too,
  // so it's capped by exploreFunctionsPerNight, not "use everything".
  exploreNightWindow: '01:00-06:00' as string,
  exploreFunctionsPerNight: 3 as number,
  // /preview: after the base seeds, an agent prepares the data the PR needs
  // to be tried out (preview.ts). Off = just the app with its seeds.
  previewPrepareData: true as boolean,
  // Even when «Cómo probar» asks for nothing beyond the base seed and
  // nobody asked for more: off, those previews get no agent (dataPlan).
  previewPrepareDataAlways: false as boolean,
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
  // Previews up at once in a workspace (#898, part 4); past it, the oldest
  // up is paused.
  previewMaxPerWorkspace: 2 as number,
  // Apps up at once in the installation (#898, part 4): previews,
  // prototypes, reproductions and explorations (domains/runtime/budget.ts).
  // A preview pauses the oldest in its way; the rest wait their turn.
  appsMaxUp: 4 as number,
  // Sessions of the chat with ronin up at once in the installation (#1079,
  // domains/chat/capacity.ts): past it, the quietest makes room.
  chatMaxLive: 6 as number,
  // Métricas, experimental: off, the dashboard doesn't have it and nothing
  // that only feeds it runs an agent.
  metricsEnabled: false as boolean,
  // The portal's requests in the dashboard (#1467), experimental: off, the role
  // Pedidos can't be given and whoever has it doesn't enter.
  requestsInDashboard: false as boolean,
  // A preview nobody took down is paused this long after it came up
  // (sweepPreviews). 0 = only on /preview stop or when the PR merges/closes.
  previewTtlMinutes: 60 as number,
  // Shared by every repo and worker on this runner: the reservations of
  // public ports (domains/previews/reservations.ts).
  previewReservationsDir: process.env.PREVIEW_RESERVATIONS_DIR || '.preview-reservations',
  // Model for the external review's worker subagents (one per criteria
  // dimension). They only gather candidates; the orchestrating session —
  // whatever model the run's Claude config uses — verifies and decides what
  // gets published, so a cheaper model here costs recall at most, not
  // precision. See docs/DESIGN.md §4.1.
  externalReviewWorkerModel: 'medium' as string,
  // A person's GitHub username, e.g. "oskr814" — not a machine hostname.
  // Same RUNNER_ID across every repo in repos.json (confirmed requirement:
  // one operator, not one runner per repo) — see docs/DESIGN.md §1 and §9.
  // In personal mode, the dev's login unless set.
  runnerId: process.env.RUNNER_ID || personal?.login || (install.people === 'one' ? 'local' : requireEnv('RUNNER_ID')),
  // Base path for the per-machine claim/checks-pending cache — namespaced
  // per active repo by local-state.ts, never read directly as a file path
  // here anymore.
  // The following three are only read by the ronin server (src/server/) —
  // deliberately not requireEnv'd here so `pnpm tick`/the cron path keeps
  // working for anyone who never sets it up. The server validates
  // webhookSecret itself at startup.
  webhookSecret: process.env.WEBHOOK_SECRET ?? '',
  // The public listener's port, where GitHub's deliveries arrive.
  // WEBHOOK_PORT is its old name, still read when SERVER_PORT isn't set.
  serverPort: Number(process.env.SERVER_PORT ?? process.env.WEBHOOK_PORT ?? 3939),
  // Whose X-Forwarded-For is believed (platform/http/client-ip.ts): the
  // proxies in front of the listeners. Empty, the private networks.
  trustedProxies: process.env.RONIN_TRUSTED_PROXIES ?? '',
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
  // `tailscale serve` by scripts/setup-server-service.sh). Off unless its URL
  // and session secret are set: without them the server only takes webhooks.
  dashboard: {
    tailnetPort: Number(process.env.SERVER_TAILNET_PORT ?? 3940),
    // Where people open it, e.g. https://<host>.<tailnet>.ts.net:8443: the
    // links in its emails are built from it.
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
    // Who sees every repo (#106), comma-separated logins. Unset, no one.
    // In personal mode, the dev is.
    admins: [...new Set([...logins(process.env.DASHBOARD_ADMINS), ...(personal ? [personal.login.toLowerCase()] : [])])] as string[],
    // The email of the first of them (#1390), who gets their account at the
    // start while nobody has one (domains/access/first-admin.ts).
    adminEmail: (process.env.DASHBOARD_ADMIN_EMAIL ?? '').trim(),
    // Who else gets in: the team, filled in from the database when the
    // server starts and after every change to it (domains/access/team.ts).
    // Only the admins until then (#834).
    allowedUsers: [] as string[],
    sessionDays: 7 as number,
    // How long a repo's GitHub read is reused (apps/api/dashboard/items/github.ts).
    githubTtlSeconds: 60,
    // Extra hosts the markdown image proxy may fetch (md-images.ts). The
    // Sonar ones are always on; this only adds. Comma-separated hostnames.
    mdImageHosts: logins(process.env.DASHBOARD_MD_IMAGE_HOSTS),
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
    sessionDays: 30 as number,
    // Its accounts and its requests: the source of truth for them, unlike
    // the local state, so it lives apart and is never pruned. Absolute, from
    // where ronin runs: its paths go to agents and to git commands that run
    // in the product repo's checkout.
    dataDir: resolve(process.env.PORTAL_DATA_DIR || 'portal-data'),
    // Requests a person can start per day unless the admin set theirs.
    dailyLimit: 5 as number,
    // Requests of a person ronin is at, at once, before they can start
    // another in the dashboard (#1467).
    atOnceLimit: 3 as number,
    // Of the requests a person approves in a day, how many may go as
    // prioritario: first in the tablero, with its own email. 0: none.
    priorityDailyLimit: 1 as number,
    // A request waiting on the person (#404, domains/portal/expire.ts): a
    // reminder this many hours after ronin's last message, and cancelled
    // after these many.
    remindHours: 12 as number,
    expireHours: 24 as number,
  },
  // The meetings whose notes the team uploads to the dashboard (#62): the
  // original file, its text and what ronin proposes from it. The only copy,
  // like the portal's, and never in the product repo: meeting notes say
  // more than an issue should.
  meetings: {
    dataDir: resolve(process.env.MEETINGS_DATA_DIR || 'meetings-data'),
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
  // Per task type, the model and effort chosen in Ajustes → Workspaces (#174),
  // put in place by applySettings below.
} as const;

// The values changed in Ajustes win over .env (platform/config/settings.ts). Applied
// here, at load, so every process starts with them; the server applies them
// again after saving one. Read from Postgres when DATABASE_URL is set
// (settings-store.ts), hence the await: every module that imports config
// waits for it.
applySettings(config as unknown as Record<string, unknown>, await readSettings());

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

// How many agent tasks run at once in the active repo: its own
// `concurrency` in repos.json, or General's.
export function concurrencyFor(): number {
  return currentRepo()?.concurrency ?? config.tickConcurrency;
}

// What a task runs with (#1137): its level in the workspace (the
// workspace's exception for it with its agent, ronin's own, or the
// workspace's level), in its agent account's models. An account that
// hasn't mapped that level runs it with ronin's size for it.
export function levelFor(taskType: string): Level {
  const agent = currentRepo()?.agent;

  return levelOfTask(taskType, agent?.tasks, agent?.level);
}

const modelFor = (taskType: string) => modelOfLevel(levelFor(taskType), currentRepo()?.agent?.levels);

// A model chosen outside the levels, for a work (work-run.ts), goes over them, at its own effort.
export function agentModelFor(taskType: string): string {
  return currentRepo()?.agent?.model || modelFor(taskType).model || config.agentModel;
}

export function agentEffortFor(taskType: string): string {
  if (currentRepo()?.agent?.model) return '';

  return modelFor(taskType).effort ?? config.agentEffort;
}

// The workspace's own level's, for what runs outside a task type.
export function defaultAgentModel(): string {
  return modelOfLevel(currentRepo()?.agent?.level ?? DEFAULT_LEVEL, currentRepo()?.agent?.levels).model || config.agentModel;
}

export function defaultAgentEffort(): string {
  return modelOfLevel(currentRepo()?.agent?.level ?? DEFAULT_LEVEL, currentRepo()?.agent?.levels).effort ?? config.agentEffort;
}

export function reviewWorkerModel(): string {
  return currentRepo()?.agent?.reviewWorkerModel ?? config.externalReviewWorkerModel;
}
