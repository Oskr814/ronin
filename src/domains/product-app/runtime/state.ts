import { basename, dirname, join } from 'node:path';
import type { AgentUser } from '@platform/agents/agent-user.js';
import { host } from '@platform/host/host.js';
import type { AppDefinition, TemplateContext } from '../manifest.js';

// Everything appUp starts is recorded in <checkout>/.ronin-app/state.json,
// so appDown can stop it even from another process (the CLI's `app down`,
// or a later tick).
//
// An app that runs from a checkout of the agent's, which the agent edits
// while it runs (#257, AppUpOptions.as), keeps it next to the checkout
// instead, in a directory of root's: the state says which processes ronin
// stops and which compose file it runs, and the agent must not write it.
export const APP_STATE_DIR = '.ronin-app';

export interface AppState {
  appName: string;
  project: string;
  // AppUpOptions.instance: a project of its own, whose images go with it.
  instance?: string;
  composeFile?: string;
  processes: Array<{ name: string; pid: number }>;
  // The agent's user its code runs as (AppUpOptions.as).
  as?: AgentUser;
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
}

export interface AppUpOptions {
  // Suffix for the compose project, so this instance runs next to the app's
  // default one.
  instance?: string;
  // Host the `{{public.…}}` templates render with — see domains/product-app/manifest.ts.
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
}

// Where an agent's checkout keeps its state: <worktrees>/.ronin-app/<name>,
// made by appUp before anything else, and gone only with the checkout
// (removeAppState) — so the agent never gets to plant a state of its own
// in the checkout for ronin to read instead.
export function outsideStateDir(dir: string): string {
  return join(dirname(dir), APP_STATE_DIR, basename(dir));
}

export async function stateDirOf(dir: string): Promise<string> {
  const outside = outsideStateDir(dir);
  return (await host().fs.exists(outside)) ? outside : join(dir, APP_STATE_DIR);
}

// Where the app of `dir` keeps its state, for a caller that keeps files of
// its own next to it (a preview's).
export function appStateDir(dir: string): Promise<string> {
  return stateDirOf(dir);
}

export async function readState(dir: string): Promise<AppState | null> {
  try {
    return JSON.parse(await host().fs.readFile(join(await stateDirOf(dir), 'state.json'), 'utf8')) as AppState;
  } catch {
    return null;
  }
}

export async function writeState(dir: string, state: AppState): Promise<void> {
  await host().fs.writeFile(join(await stateDirOf(dir), 'state.json'), JSON.stringify(state, null, 2));
}

// Once an agent's checkout is gone, its state goes too — never before: with
// the checkout still there, the next appDown would read the one inside it.
export async function removeAppState(dir: string): Promise<void> {
  await host().fs.rm(outsideStateDir(dir), { recursive: true, force: true });
}

export function composeArgs(state: Pick<AppState, 'project' | 'composeFile'>): string[] {
  return ['compose', '-p', state.project, ...(state.composeFile ? ['-f', state.composeFile] : [])];
}
