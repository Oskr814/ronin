import type { Mail } from '@platform/notify/notifier.js';
import type { LinkKind } from '@domains/portal/types.js';
import type { HttpBindings } from '@hono/node-server';
import type { Perm, Role, SetName } from './team.js';
import type { NotifyEvent } from '@platform/notify/notifications.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export type Permission = 'admin' | 'maintain' | 'push' | 'triage' | 'pull';

export interface Access {
  admin: boolean;
  // The productRepo of each repo the session sees, and the permission that lets it.
  // `perms`: what it can do there (#174, access/team.ts), once worked out.
  // 'dado-en-ronin': given in Ajustes → Usuarios, to someone without their GitHub account connected.
  repos: Array<{ repo: string; permission: Permission | 'admin-del-tablero' | 'dado-en-ronin'; perms?: Perms }>;
}

export type Send = (mail: Mail, fromName: string) => Promise<void>;

export interface AccountOf {
  email: string;
  hasPassword: boolean;
  disabled: boolean;
  link?: { kind: LinkKind; expiresAt: string };
}

export interface Session {
  login: string;
  // The GitHub token of whoever logged in, to act on GitHub as them.
  token: string;
}

// What the dashboard's route groups find in c.env, next to the Node request.
// `scope`: the workspace the page is in, and the person's others (workspace-scope.ts).
export type DashboardBindings = HttpBindings & { session: Session; access: Access; scope?: WorkspaceScope };

export type DashboardEnv = { Bindings: DashboardBindings };

export type Perms = Record<Perm, boolean>;

// What a member does in a repo: one of these sets, or their own choice of
// the three. Deploying goes apart, given repo by repo: it was admins only
// before (#158), and no set turns it on for everyone.
export type SetPerms = Omit<Perms, 'desplegar'>;

export interface WorkspaceGrant {
  role?: Role;
  desplegar?: boolean;
}

// A repo's exception to the workspace's role (#713): `role` and `desplegar`.
// What was saved repo by repo before (#174) still reads as one: `set` is
// its role, `hidden` is none, and `custom` (Personalizado, gone) the
// nearest role.
export interface RepoGrant {
  role?: Role;
  desplegar?: boolean;
  set?: SetName;
  custom?: SetPerms;
  hidden?: boolean;
}

export interface Member {
  name?: string;
  email?: string;
  // Who they are in each repo's Linear team, by productRepo.
  linear?: Record<string, { id: string; name: string }>;
  role?: 'admin' | 'member';
  // Their role in each workspace, by slug (#713).
  workspaces?: Record<string, WorkspaceGrant>;
  repos?: Record<string, RepoGrant>;
  addedBy?: string;
  addedAt?: string;
  lastSeenAt?: string;
  // The emails they chose per repo (#174, stage 4; platform/notify/notifications.ts reads them).
  notify?: Record<string, NotifyEvent[]>;
}

export interface TeamFile {
  people: Record<string, Member>;
  // Who gets in: anyone GitHub lets triage a repo, or only the people listed
  // here (and the admins). Unset, DASHBOARD_ALLOWED_USERS decides, as before.
  entrada?: 'github' | 'lista';
  // The set of a member in a repo they have none chosen for. Unset: todo.
  // Since #713, what a workspace without its own default takes.
  porDefecto?: SetName;
  // Each workspace's default role, by slug (#713): the one of whoever
  // enters it without one chosen.
  workspaceDefaults?: Record<string, Role>;
}

export interface WorkspaceOption {
  slug: string;
  name: string;
  repos: string[];
  // The slugs it had before (#662): a cookie or a link with one of them still finds it.
  aliases: string[];
}

// `current`: the one applied, null when there's nothing to choose.
// `list`: the person's, each with only the repos they see there.
export interface WorkspaceScope {
  current: string | null;
  list: WorkspaceOption[];
}
