import { sql } from 'kysely';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { getPrFileStatuses } from '@platform/github/github.js';
import { log } from '@platform/logger.js';
import { countsAsCode, scopeOf, SCOPES, type ChangeFacts, type Scope, type TechnicalProposal } from '@platform/agents/scope.js';
import { readZones, zonesTouched, type Zone } from '@platform/agents/zones.js';
import { repoAppPaths } from '../items/new-issue.js';

// What came of each change ronin made (#739). The scope that counts is the
// diff's, with the same rules and zones as the estimate: a technical
// proposal only picks the path. What the diff touched and the proposal
// didn't name is its deviation, which raises the review and tells how well
// ronin estimates. One row per merged PR, per app and scope: what autonomy
// is earned from.

export interface Outcome {
  repo: string;
  pr: number;
  app: string | null;
  source: 'portal' | 'issue';
  requestNumber?: number;
  issueNumber?: number;
  estimated: Scope | null;
  actual: Scope;
  reasons: string[];
  deviation: Deviation | null;
  files: number;
  mergedAt: string;
}

export interface Deviation {
  files: string[];
  zones: string[];
}

// What a diff is, in the facts the scope rules read. Without patches, from
// the paths: a migration's folder or a .sql is the schema; a manifest, a
// dependency; a new page, screen, controller or routes file, something new.
const SCHEMA = /(^|\/)migrations?\/|\.sql$/i;
const MANIFEST = /(^|\/)(package\.json|[^/]+\.csproj|requirements[^/]*\.txt|pyproject\.toml|go\.mod|Gemfile|composer\.json|Cargo\.toml)$/;
const CREATES = /(Page|Screen|View)\.(tsx|jsx|vue|svelte)$|(^|\/)page\.(tsx|jsx)$|Controller\.[a-z]+$|(^|\/)routes?\.(ts|tsx|js)$/;

export function diffFacts(files: Array<{ path: string; added: boolean }>): ChangeFacts {
  const code = files.filter((f) => countsAsCode(f.path));

  return {
    files: code.map((f) => f.path),
    creates: code.some((f) => f.added && CREATES.test(f.path)),
    schema: files.some((f) => SCHEMA.test(f.path)),
    dependencies: files.some((f) => MANIFEST.test(f.path)),
    integrations: false,
    found: true,
  };
}

// What of the diff the technical proposal didn't foresee: code files it
// didn't name, and zones only the diff touches. Null when it foresaw it all.
export function deviationOf(proposal: TechnicalProposal, diffFiles: string[], zones: Zone[]): Deviation | null {
  const named = new Set(proposal.files);
  const files = diffFiles.filter((f) => countsAsCode(f) && !named.has(f));
  const planned = new Set(zonesTouched(proposal.files, zones).map((h) => h.zone.glob));
  const zonesHit = zonesTouched(diffFiles, zones)
    .map((h) => h.zone.glob)
    .filter((g) => !planned.has(g));

  return files.length || zonesHit.length ? { files, zones: zonesHit } : null;
}

// The app most of the code files fall in, by the folders of ronin.app.json.
export function appOf(files: string[], appPaths: Record<string, string>): string | null {
  const counts = new Map<string, number>();
  for (const f of files.filter(countsAsCode))
    for (const [app, path] of Object.entries(appPaths)) if (f.startsWith(`${path.replace(/\/$/, '')}/`)) counts.set(app, (counts.get(app) ?? 0) + 1);

  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export async function recordOutcome(db: Db, o: Outcome): Promise<void> {
  const row = {
    repo: o.repo,
    pr: o.pr,
    app: o.app,
    source: o.source,
    request_number: o.requestNumber ?? null,
    issue_number: o.issueNumber ?? null,
    estimated_scope: o.estimated,
    actual_scope: o.actual,
    reasons: JSON.stringify(o.reasons),
    deviation: o.deviation ? JSON.stringify(o.deviation) : null,
    files: o.files,
    merged_at: o.mergedAt,
  };
  await db
    .insertInto('work_outcomes')
    .values(row)
    .onConflict((oc) => oc.columns(['repo', 'pr']).doUpdateSet({ ...row, recorded_at: sql`now()` }))
    .execute();
}

// A deviation recorded before a file stopped counting (a generated one,
// ronin's own spec): read again with today's rules, so the history doesn't
// keep failing a case for what no longer counts.
function stillDeviates(d: Deviation | null): Deviation | null {
  if (!d) return null;
  const files = (d.files ?? []).filter(countsAsCode);

  return files.length || d.zones?.length ? { files, zones: d.zones ?? [] } : null;
}

export async function listOutcomes(db: Db, opts: { repos: string[]; since?: Date }): Promise<Outcome[]> {
  if (!opts.repos.length) return [];
  let q = db.selectFrom('work_outcomes').selectAll().where('repo', 'in', opts.repos);
  if (opts.since) q = q.where('merged_at', '>=', opts.since);
  const rows = await q.orderBy('merged_at', 'desc').execute();

  return rows.map((r) => ({
    repo: r.repo,
    pr: r.pr,
    app: r.app,
    source: r.source === 'portal' ? 'portal' : 'issue',
    ...(r.request_number !== null ? { requestNumber: r.request_number } : {}),
    ...(r.issue_number !== null ? { issueNumber: r.issue_number } : {}),
    estimated: SCOPES.includes(r.estimated_scope as Scope) ? (r.estimated_scope as Scope) : null,
    actual: SCOPES.includes(r.actual_scope as Scope) ? (r.actual_scope as Scope) : 'A4',
    reasons: Array.isArray(r.reasons) ? (r.reasons as string[]) : [],
    deviation: stillDeviates(r.deviation as Deviation | null),
    files: r.files,
    mergedAt: new Date(r.merged_at).toISOString(),
  }));
}

// A merged PR of the active repo, as an outcome: its files, the zones on the
// base branch and, for a portal request, the technical proposal it came
// with. Best effort: without a database, or when GitHub doesn't answer,
// nothing is recorded and nothing else stops.
export async function noteMergedChange(input: {
  pr: number;
  source: Outcome['source'];
  requestNumber?: number;
  issueNumber?: number;
  app?: string;
  proposal?: { technical: TechnicalProposal; estimated: Scope };
  mergedAt?: Date;
}): Promise<Outcome | null> {
  const db = getDb();
  if (!db) return null;
  const entry = activeRepo();
  try {
    const [files, zones, appPaths] = await Promise.all([
      getPrFileStatuses(input.pr),
      readZones(entry.productRepoPath, entry.worktreeBaseRef ?? config.worktreeBaseRef),
      input.app ? Promise.resolve({}) : repoAppPaths(entry),
    ]);
    const facts = diffFacts(files);
    const actual = scopeOf(facts, zones);
    const outcome: Outcome = {
      repo: entry.productRepo,
      pr: input.pr,
      app: input.app ?? appOf(facts.files, appPaths),
      source: input.source,
      ...(input.requestNumber !== undefined ? { requestNumber: input.requestNumber } : {}),
      ...(input.issueNumber !== undefined ? { issueNumber: input.issueNumber } : {}),
      estimated: input.proposal?.estimated ?? null,
      actual: actual.scope,
      reasons: actual.reasons,
      deviation: input.proposal
        ? deviationOf(
            input.proposal.technical,
            files.map((f) => f.path),
            zones,
          )
        : null,
      files: facts.files.length,
      mergedAt: (input.mergedAt ?? new Date()).toISOString(),
    };
    await recordOutcome(db, outcome);
    log.info(`autonomía: ${entry.productRepo}#${input.pr} quedó ${outcome.actual}${outcome.estimated ? ` (estimado ${outcome.estimated})` : ''}`);

    return outcome;
  } catch (error) {
    log.error(`autonomía: no se pudo anotar el resultado de ${entry.productRepo}#${input.pr}`, error);

    return null;
  }
}
