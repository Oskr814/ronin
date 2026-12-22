import type { AgentUser } from '@platform/agents/agent-user.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export interface EvidenceFile {
  // The local file.
  src: string;
  // Where it goes inside the branch, e.g. "backoffice/2026-10-12-7/F-0003/antes-1.png".
  path: string;
}

// One step of bringing an app up, run in order:
// - compose: start the manifest's compose files, with every published port
//   remapped to a free one (see domains/runtime/app/env.ts's rewriteComposeConfig).
// - run: a command that has to finish (install, seed, migrate).
// - start: a long-running process (a dev server), stopped by appDown.
// - wait: poll a URL until it answers, e.g. an API that migrates on startup.
//
// `rerunOn`: globs over the repo's paths (`pnpm-lock.yaml`,
// `apps/api/src/migrations/**`). When a running preview moves to a new
// commit of its PR, only the steps whose globs match a changed file run
// again — the dev servers pick up the rest on their own (see
// stepsToRerun).
export type AppStep =
  | { compose: 'up'; rerunOn?: string[] }
  | { run: string; name?: string; cwd?: string; env?: Record<string, string>; timeoutSeconds?: number; rerunOn?: string[] }
  | { start: string; name: string; cwd?: string; env?: Record<string, string>; rerunOn?: string[] }
  | { wait: string; name?: string; timeoutSeconds?: number; rerunOn?: string[] };

// A step of the browser login, run with Playwright for each user — see
// domains/runtime/browser.ts. `{{username}}`/`{{password}}` are filled per user.
export type LoginStep = { goto: string } | { click: string } | { fill: string; value: string } | { waitForUrl: string } | { waitFor: string };

export interface AppUser {
  role: string;
  username: string;
  password: string;
  // Free text the team adds about who uses this role and how ("bodega lo
  // usa desde el teléfono") — exploration reads it as context.
  notes?: string;
}

export interface Viewport {
  width: number;
  height: number;
  isMobile?: boolean;
}

export interface AppDefinition {
  // The app's own directory in the repo — what exploration diffs to find
  // out which of its functions changed.
  path: string;
  // `env`: variables of a service that replace the ones its compose file
  // sets, with the manifest's templates: a compose that pins the API's URL
  // for the browser (`http://localhost:5001`) can't know the port ronin
  // gives it.
  compose?: { files: string[]; env?: Record<string, Record<string, string>> };
  steps: AppStep[];
  baseUrl: string;
  // Where a logged-in user lands; exploration starts there.
  homePath?: string;
  users: AppUser[];
  login: LoginStep[];
  viewports: { desktop: Viewport; mobile: Viewport };
  // The files and directories whose content defines the base data (seeds,
  // migrations), for the preview's seed catalog — see domains/previews/seed-catalog.ts.
  // Without it, a convention finds them.
  seedPaths?: string[];
  // The data a preview keeps between runs (app/snapshot.ts): once the step
  // named `after` succeeds, the volumes of the compose `services` hold the
  // base data, and the next preview with the same seeds starts from a copy
  // of them instead of seeding again.
  snapshot?: AppSnapshot;
}

export interface AppSnapshot {
  after: string;
  services: string[];
}

// What a template in the manifest can reference: `{{ports.<service>.<port>}}`
// (the host port a compose service's container port was remapped to),
// `{{port.<name>}}` (a free port reserved by name, e.g. for a dev server),
// `{{compose}}` (the docker compose command for this app's stack, with its
// project and file) and `{{dir}}` (the checkout's absolute path).
//
// For whatever a browser reaches — the page itself, and the API it calls —
// `{{public.ports.<service>.<port>}}` and `{{public.port.<name>}}` render
// the URL that port answers on for whoever is looking at the app, and
// `{{publicHost}}` its host (for a dev server that checks the Host header).
// Normally that's http://127.0.0.1:<port>; in a /preview it's the runner's
// tailnet name over HTTPS, so another machine can use the app (see
// preview.ts), and in personal mode's (#596) http://localhost on a port of
// the preview range.
//
// `{{local.port.<name>}}` and `{{local.ports.<service>.<port>}}` are the same
// port as without `local.`, but a loopback URL written with them in a
// `start` step's env stays loopback (publicizeTemplate): for a URL only the
// app's server calls, like the API a Next.js server action reaches. The
// runner can't reach its own tailnet name from inside its container.
export interface TemplateContext {
  ports: Record<string, Record<string, number>>;
  port: Record<string, number>;
  compose: string;
  dir: string;
  publicHost?: string;
  // With publicHost: https (the tailnet), unless it says http (personal
  // mode's localhost, #596).
  publicScheme?: 'http' | 'https';
  // The port each local one is published on, when that isn't the same
  // number: a preview publishes in its own range (preview.ts).
  publicPorts?: Record<string, number>;
}

export interface AppState {
  appName: string;
  project: string;
  // AppUpOptions.instance: a project of its own, whose images go with it.
  instance?: string;
  composeFile?: string;
  processes: Array<{ name: string; pid: number }>;
  // The agent's user its code runs as (AppUpOptions.as).
  as?: AgentUser;
  // The names of the variables its compose file was written with (app/vars.ts): never a value.
  vars?: string[];
  // Set once the app is fully up — what attachApp needs to hand a running
  // app to another process.
  baseUrl?: string;
  ctx?: TemplateContext;
}

export interface AppSession {
  appName: string;
  app: AppDefinition;
  dir: string;
  baseUrl: string;
  ctx: TemplateContext;
  stateDir: string;
  // How long each step of the manifest took on this run (appUp, appRerun),
  // and the wait for baseUrl at the end. An app attached from another
  // process (attachApp) has none.
  steps?: StepTiming[];
}

// One step of a run of the app: its label (stepLabel), how long it took,
// and whether it ran, failed, or wasn't run (not one of the steps to run
// again, or after one that failed).
export interface StepTiming {
  step: string;
  ms: number;
  outcome: 'ran' | 'failed' | 'skipped';
}

export interface AppUpOptions {
  // Suffix for the compose project, so this instance runs next to the app's
  // default one.
  instance?: string;
  // Host the `{{public.…}}` templates render with — see domains/runtime/manifest.ts.
  publicHost?: string;
  // And its scheme, https unless said otherwise.
  publicScheme?: 'http' | 'https';
  // Gives the port a local one will be published on, when the caller
  // publishes in a range of its own; without it the public port is the
  // local one.
  publicPort?: (localPort: number) => Promise<number>;
  // The manifest's text, instead of the checkout's ronin.app.json.
  manifest?: string;
  // The checkout is the agent's (#257): what runs the app's code — its
  // installs, builds and dev servers — runs as that user, with nothing of
  // ronin's environment, and the app's state stays out of the checkout.
  as?: AgentUser;
  // The commit the checkout is at. With it, an app whose manifest has
  // `snapshot` keeps a copy of its data after seeding and starts the next
  // time from it (app/snapshot.ts): what a preview passes.
  snapshotCommit?: string;
  // The variables a person gave it (app/vars.ts): for its processes and
  // containers only. With any, it neither keeps nor uses a snapshot: what
  // it seeds may have them, and the copy is for other previews.
  vars?: Record<string, string>;
}

// A shot ready to deliver: always an image file (an HTML after is rendered),
// still inside the run's output dir.
export interface PrototypeShot {
  path: string;
  nota?: string;
  viewport: 'desktop' | 'mobile';
}

export interface PrototypeDraft {
  appName: string;
  resumen: string;
  // The same for the dev who decides, in parts (#406).
  team?: TeamNotes;
  // What the agent wrote for whoever asked, when the task asks for it (the
  // request portal).
  mensaje?: string;
  antes: PrototypeShot[];
  despues: PrototypeShot[];
  patch: string;
  // The script its captures came from (#411), when it wrote one.
  script?: string;
  // What it learned about the app, for its bitácora (#412), as the agent
  // wrote it: domains/knowledge's parseLearned reads it.
  learned?: unknown;
}

// What every task run on the app gets, from runOnApp.

export interface PrototypeTaskBase extends RunningApp {
  checkoutDir: string;
  // With a diff to start from: whether it applied (false: the base moved
  // and it no longer does, so the run starts from the base).
  startedFrom?: { applied: boolean };
  outputPath: string;
  mcpConfigPath: string;
  // The captures from a script (#411): the command that runs one, to which
  // the agent adds its script and the phase, and where it writes it.
  shots: { command: string; scriptPath: string };
}

// What a run on the app left, for whoever reads its result: while it lasts,
// its output dir and checkout still exist.
export interface AppRun {
  appName: string;
  dir: string;
  outDir: string;
  outputPath: string;
  // What the app's own startup changed, left out of the diff.
  generated: string[];
  // The draft the agent left in the checkout, as a diff (draftDiff).
  diff: () => Promise<string>;
  // A screenshot or an HTML file the agent named, as an image file.
  shot: (path: string, name: string) => Promise<{ path: string; viewport: 'desktop' | 'mobile' }>;
  // The script of captures the agent left (#411), if any.
  script: () => Promise<string | undefined>;
}

export interface PrototypeBrowser {
  // The MCP server's name, e.g. "admin-desktop".
  server: string;
  role: string;
  viewport: 'desktop' | 'mobile';
  notes?: string;
}

// The app a task runs on (app-run.ts's runOnApp).
export interface RunningApp {
  appName: string;
  appPath: string;
  outDir: string;
  baseUrl: string;
  homePath: string;
  browsers: PrototypeBrowser[];
}

export interface TeamNotes {
  changes: string[];
  tests: Array<{ ok: boolean; text: string }>;
  decide: string[];
  risks: string[];
}
