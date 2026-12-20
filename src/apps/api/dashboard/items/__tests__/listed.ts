import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Session } from '@domains/access/types.js';
import { listActions as listOf, runAction as runListed } from '../actions.js';
import type { Post, RunActionDeps } from '../actions/run.js';
import type { ItemDetail, ItemRef, RepoGithub, Wake } from '../types.js';

// An item's list and running one of its actions, from the same item, as
// actionsOf and the route do, for someone with the permission and no account
// connected. `paths`: each app's folder; without it, the apps have none.

const appsOf = (apps: string[], paths: Record<string, string>) => Object.fromEntries(apps.map((a) => [a, paths[a] ?? '']));

export function listActions(
  ref: ItemRef,
  gh: RepoGithub | undefined,
  detail: ItemDetail | undefined,
  _login: string,
  apps: string[] = [],
  paths: Record<string, string> = {},
) {
  return listOf({ ref, gh, detail, apps: appsOf(apps, paths), person: { can: true, identity: null, ronin: null } });
}

export function runAction(
  entry: RepoEntry,
  ref: ItemRef,
  gh: RepoGithub | undefined,
  detail: ItemDetail | undefined,
  session: Session,
  id: string,
  text?: unknown,
  post?: Post,
  apps: string[] = [],
  app?: unknown,
  close?: RunActionDeps['close'],
  wake?: Wake,
  rerun?: RunActionDeps['rerun'],
  base?: string,
  fresh?: boolean,
) {
  const actions = listActions(ref, gh, detail, session.login, apps);

  return runListed(
    entry,
    ref,
    actions,
    session,
    { id, text, app, ...(base !== undefined ? { base } : {}), ...(fresh ? { fresh } : {}) },
    { wake, post, close, rerun },
  );
}
