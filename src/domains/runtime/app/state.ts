import { basename, dirname, join } from 'node:path';
import { host } from '@platform/host/host.js';
import type { AppDefinition, TemplateContext, AppState } from '@domains/runtime/types.js';

// Everything appUp starts is recorded in <checkout>/.ronin-app/state.json,
// so appDown can stop it even from another process (the CLI's `app down`,
// or a later tick).
//
// An app that runs from a checkout of the agent's, which the agent edits
// while it runs (#257, AppUpOptions.as), keeps it next to the checkout
// instead, in a directory of root's: the state says which processes ronin
// stops and which compose file it runs, and the agent must not write it.
export const APP_STATE_DIR = '.ronin-app';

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
