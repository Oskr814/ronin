import { sql } from 'kysely';
import { migrateCredentials, PERSONAL_TOKEN_SOURCE } from '@platform/integrations/registry/credentials.js';
import { CLAUDE_TOKEN_PURPOSE } from '@platform/claude/claude-tokens.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { accountName } from '@platform/claude/claude-usage.js';
import { config } from '@platform/config/config.js';
import { loadRepos } from '@platform/config/repos.js';
import { teamAdmins } from '@domains/access/team.js';
import type { Db } from '@platform/db/db.js';
import { readStateDb } from '@platform/state/local-state-db.js';
import { applyRepo, type Diff } from './apply.js';
import { bootstrap, importRequests, linkbackConnection, type ClaudeAccount } from './bootstrap.js';
import { readSnapshot } from './github-read.js';
import { modelIssueNumbers } from './ingest.js';
import { mapRepo, ownSnapshot, type Snapshot } from './mapping.js';
import { Recorder, type Counts } from './recorder.js';
import { install } from '@platform/config/reach.js';

// One pass of the import of a project (#501, §8 step 1): read GitHub, map
// it, compare it against the model, note each difference and bring the
// model up to date — all in one transaction, so a pass that fails leaves
// the model as it was. It only reads GitHub and only writes the model's
// tables: ronin goes on deciding with the labels.
//
// How it went is kept per project in sync_cursors (the GitHub connection,
// scope `model-import:<repo>`): when the last pass read GitHub (what tells
// a difference that is GitHub having moved since then from one that isn't),
// and since when the passes find no mismatch. It is the read's cursor, like
// the ones the reconciliation will keep (§7), and a project's own: settings
// would be the installation's.

export const DEFAULT_DAYS = 30;

export interface ImportCursor {
  lastPassAt: string;
  // The first pass of the current run of passes without a mismatch; null
  // while the last one had any (or there was only the first pass).
  matchingSince: string | null;
  lastMismatchAt: string | null;
  lastDiffAt: string | null;
}

export interface ImportResult {
  repo: string;
  dryRun: boolean;
  firstPass: boolean;
  calls: number;
  counts: Record<string, Counts>;
  diffs: Diff[];
  cursor: ImportCursor;
}

export interface ImportOptions {
  repo: string;
  dryRun?: boolean;
  // How far back the closed issues and PRs are read.
  days?: number;
  now?: () => Date;
  read?: (repo: string, since: Date) => Promise<{ snapshot: Snapshot; calls: number }>;
  repos?: RepoEntry[];
  admins?: string[];
  roninLogin?: string;
  // Personal mode (#503): GitHub writes with the dev's token.
  personal?: boolean;
  // In personal mode, the issues to bring besides the works the model
  // already has: the one the dev just delegated (#592).
  adopt?: number[];
}

export const cursorScope = (repo: string) => `model-import:${repo}`;

export function claudeAccounts(repos: RepoEntry[]): ClaudeAccount[] {
  const accounts = new Map<string, ClaudeAccount>();
  for (const entry of repos) {
    const dir = entry.claudeConfigDir ?? config.claudeConfigDir ?? '';
    const name = accountName(dir);
    const account = accounts.get(name) ?? { name, claudeConfigDir: dir, repos: [] };
    account.repos!.push(entry.productRepo);
    accounts.set(name, account);
  }

  return [...accounts.values()];
}

class DryRun extends Error {}

export async function runModelImport(db: Db, opts: ImportOptions): Promise<ImportResult> {
  const repos = opts.repos ?? (await loadRepos());
  const entry = repos.find((r) => r.productRepo === opts.repo);
  if (!entry) throw new Error(`${opts.repo} no está en ronin`);

  const roninLogin = (opts.roninLogin ?? config.githubLogin).toLowerCase();
  // In personal mode (#503) that login is the dev's: a person, the
  // responsible of every work, and no login is ronin's.
  const personal = opts.personal ?? install().ownAccount;
  const startedAt = (opts.now ?? (() => new Date()))();
  const since = new Date(startedAt.getTime() - (opts.days ?? DEFAULT_DAYS) * 24 * 60 * 60_000);

  const read = await (opts.read ?? readSnapshot)(opts.repo, since);
  const calls = read.calls;
  // In personal mode (#592), only what the dev delegated: the works the
  // model has and the issue being delegated, with their PRs. The repo can
  // be a team ronin's too, whose issues and PRs aren't this one's.
  const snapshot = personal ? ownSnapshot(read.snapshot, new Set([...(await modelIssueNumbers(db, opts.repo)), ...(opts.adopt ?? [])])) : read.snapshot;

  const state = await readStateDb(db, opts.repo);
  const portal = await db.selectFrom('portal_requests').select(['number', 'data']).where('repo', '=', opts.repo).execute();
  const requestOfIssue = new Map<number, number>();
  for (const r of portal) {
    const issue = (r.data as { issue?: { number?: number } } | null)?.issue?.number;
    if (typeof issue === 'number') requestOfIssue.set(issue, r.number);
  }

  const mapped = mapRepo(snapshot, {
    repo: opts.repo,
    roninLogin: personal ? '' : roninLogin,
    ...(personal ? { defaultResponsible: roninLogin } : {}),
    blocks: state.blocks,
    requestOfIssue,
    requestNumbers: new Set(portal.map((r) => r.number)),
  });
  const ordered = await db.selectFrom('commands').select('requested_by').distinct().execute();

  let result: ImportResult | undefined;
  try {
    await db.transaction().execute(async (trx) => {
      // One pass at a time, the CLI's and the scheduled one: the workspace,
      // the connections and the people are the installation's.
      await sql`select pg_advisory_xact_lock(hashtext('model-import'))`.execute(trx);
      const rec = new Recorder(trx);

      const boot = await bootstrap(rec, {
        repos,
        repo: opts.repo,
        roninLogin,
        // The team's (#663), from the base: the runner, where this runs on
        // schedule, never loads them into config.dashboard.
        admins: opts.admins ?? (await teamAdmins()),
        people: [...mapped.people, ...ordered.map((c) => c.requested_by)],
        accounts: claudeAccounts(repos),
        githubApp: Boolean(config.githubApp.appId),
        personal,
      });

      const projectId = boot.projectByRepo.get(opts.repo);
      // The repo's workspace (#501, workspaces): someone added it there (#662).
      const workspaceId = boot.workspaceByRepo.get(opts.repo);
      if (!projectId || !workspaceId) throw new Error(`${opts.repo} no está en ningún workspace: se suma en Ajustes → Workspaces`);
      const requestByNumber = await importRequests(rec, workspaceId, projectId, opts.repo);
      // Its works and changes are its workspace's GitHub's (#688): another
      // workspace's own connection, whose writes go with its App or token.
      // The installation's otherwise.
      const own = await trx
        .selectFrom('workspaces')
        .innerJoin('connections', 'connections.id', 'workspaces.code_connection_id')
        .select('connections.id')
        .where('workspaces.id', '=', workspaceId)
        .where('connections.integration', '=', 'github')
        .where('connections.disabled_at', 'is', null)
        .executeTakeFirst();
      const githubId = own?.id ?? boot.githubId;

      const scope = cursorScope(opts.repo);
      const saved = await trx
        .selectFrom('sync_cursors')
        .select('cursor')
        .where('connection_id', '=', boot.githubId)
        .where('scope', '=', scope)
        .executeTakeFirst();
      const prev = saved ? (JSON.parse(saved.cursor) as ImportCursor) : null;

      const linearEnv = entry.linear?.apiKeyEnv;
      const diffs = await applyRepo(
        {
          rec,
          repo: opts.repo,
          workspaceId,
          projectId,
          githubId,
          linearId: async () => (linearEnv ? boot.linearByEnv.get(linearEnv)! : linkbackConnection(rec)),
          agentId: boot.agentByAccount.get(accountName(entry.claudeConfigDir ?? config.claudeConfigDir ?? '')) ?? null,
          userByLogin: boot.userByLogin,
          requestByNumber,
          lastPassAt: prev?.lastPassAt ?? null,
        },
        mapped,
      );

      // The first pass has no model to compare against: only what it can't
      // map is noted, the rest is in the events of what it created.
      for (const d of diffs) {
        if (!prev && d.class === 'drift') continue;

        await rec.event(
          d.entityType ?? null,
          d.entityId ?? null,
          'import.diff',
          {
            repo: opts.repo,
            what: d.what,
            ref: d.ref,
            class: d.class,
            ...(d.expected !== undefined ? { expected: d.expected } : {}),
            ...(d.found !== undefined ? { found: d.found } : {}),
            ...(d.detail !== undefined ? { detail: d.detail } : {}),
          },
          boot.githubId,
        );
      }

      const now = startedAt.toISOString();
      const mismatch = diffs.some((d) => d.class === 'mismatch');
      const cursor: ImportCursor = {
        lastPassAt: now,
        matchingSince: mismatch || !prev ? null : (prev.matchingSince ?? now),
        lastMismatchAt: mismatch ? now : (prev?.lastMismatchAt ?? null),
        lastDiffAt: diffs.length ? now : (prev?.lastDiffAt ?? null),
      };

      await trx
        .insertInto('sync_cursors')
        .values({ connection_id: boot.githubId, scope, cursor: JSON.stringify(cursor) })
        .onConflict((oc) => oc.columns(['connection_id', 'scope']).doUpdateSet({ cursor: JSON.stringify(cursor), updated_at: now }))
        .execute();

      result = { repo: opts.repo, dryRun: Boolean(opts.dryRun), firstPass: !prev, calls, counts: rec.counts, diffs, cursor };
      if (opts.dryRun) throw new DryRun();
    });
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
  }

  // The connections it just made, with the credentials that still lived
  // elsewhere (#501): on a new installation, its first pass.
  if (!opts.dryRun && config.connectionsKey) {
    await migrateCredentials(db, {
      key: config.connectionsKey,
      env: process.env,
      ...(install().ownAccount ? { envSource: PERSONAL_TOKEN_SOURCE } : {}),
      sessionSecret: config.dashboard.sessionSecret,
      claudeTokenPurpose: CLAUDE_TOKEN_PURPOSE,
    });
  }

  return result!;
}

// Since when a project's passes find no mismatch, for whoever asks (the CLI,
// later the dashboard): null without a pass, or with a mismatch in the last one.
export async function importStatus(db: Db, repo: string): Promise<ImportCursor | null> {
  const row = await db
    .selectFrom('sync_cursors')
    .innerJoin('connections', 'connections.id', 'sync_cursors.connection_id')
    .select('sync_cursors.cursor')
    .where('connections.integration', '=', 'github')
    .where('sync_cursors.scope', '=', cursorScope(repo))
    .executeTakeFirst();
  return row ? (JSON.parse(row.cursor) as ImportCursor) : null;
}
