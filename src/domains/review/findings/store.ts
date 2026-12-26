import { sql, type Selectable } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { PrFindingsTable } from '@platform/db/schema.js';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { publishQuietly } from '@platform/events/bus.js';
import { rowsOf } from '../present/diff.js';
import { place, type LineText } from './anchor.js';
import type { FindingConfidence, FindingSeverity } from '../types.js';
import type { FindingDetail, FindingKind, FindingOrigin, FindingSide, FindingStatus, StoredFinding } from './types.js';

// A PR's findings (#1149), table pr_findings. A new analysis adds to them,
// it doesn't start over: one on the same line and piece, of the same kind,
// is the same finding. A resolved one stays resolved while its line is the
// same; if its line changed, the finding on the new line is a new one.

type Row = Selectable<PrFindingsTable>;

const COLUMNS = [
  'id',
  'repo',
  'pr',
  'path',
  'side',
  'line_from',
  'line_to',
  'snippet',
  'line_text',
  'kind',
  'title',
  'text',
  'severity',
  'confidence',
  'fix',
  'fix_code',
  'status',
  'origin',
  'found_sha',
  'seen_sha',
  'fixed_sha',
  'resolved_by',
  'resolved_at',
  'created_at',
  'updated_at',
  'talked',
] as const;

function toFinding(row: Row): StoredFinding {
  return {
    id: row.id,
    repo: row.repo,
    pr: row.pr,
    path: row.path,
    side: row.side as FindingSide,
    lineFrom: row.line_from,
    lineTo: row.line_to,
    snippet: row.snippet,
    lineText: row.line_text,
    kind: row.kind as FindingKind,
    title: row.title,
    text: row.text,
    severity: row.severity as FindingSeverity | null,
    confidence: row.confidence as FindingConfidence | null,
    fix: row.fix,
    fixCode: row.fix_code,
    status: row.status as FindingStatus,
    origin: row.origin as FindingOrigin,
    foundSha: row.found_sha,
    seenSha: row.seen_sha,
    fixedSha: row.fixed_sha,
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    talked: row.talked,
  };
}

const told = (db: Db, repo: string, pr: number) => publishQuietly(db, { type: 'findings', repo, number: pr });

// What an analysis says (present/types.ts' Finding): only one on lines of the diff is kept.
export interface NewFinding extends FindingDetail {
  path: string;
  from?: number;
  to?: number;
  old?: boolean;
  snippet?: string;
  kind: FindingKind;
  title: string;
  text: string;
}

export interface Saved {
  added: number;
  updated: number;
  // Already resolved on the same line: they don't come back.
  kept: number;
  // Not on lines of the diff: nothing to anchor them to.
  skipped: number;
  // Each one's id, in the order given: null for one skipped or already resolved (#1149, part 3).
  ids: Array<string | null>;
}

// The review always says how grave one is; a mark of the chat doesn't, and leaves what the review said.
const detailOf = (f: FindingDetail) =>
  f.severity ? { severity: f.severity, confidence: f.confidence ?? null, fix: f.fix ?? null, fix_code: f.fixCode ?? null } : {};

const OPEN: FindingStatus[] = ['open', 'stale'];

// An analysis's findings, at the head it read, each anchored to its first
// line's text (`lineText`, from that head's diff).
export async function saveFindings(
  db: Db,
  a: { repo: string; pr: number; headSha: string; origin: FindingOrigin; findings: NewFinding[]; lineText: LineText },
): Promise<Saved> {
  const saved: Saved = { added: 0, updated: 0, kept: 0, skipped: 0, ids: [] };

  await db.transaction().execute(async (tx) => {
    // One analysis of the PR at a time: two at once would add the same finding twice.
    await sql`select pg_advisory_xact_lock(hashtext(${`pr_findings ${a.repo}#${a.pr}`}))`.execute(tx);
    const known = await tx.selectFrom('pr_findings').select(COLUMNS).where('repo', '=', a.repo).where('pr', '=', a.pr).execute();

    for (const f of a.findings) {
      const side: FindingSide = f.old ? 'old' : 'new';
      const lineText = f.from === undefined ? null : a.lineText(f.path, side, f.from);
      if (f.from === undefined || lineText === null) {
        saved.skipped++;
        saved.ids.push(null);
        continue;
      }

      const snippet = f.snippet ?? null;
      const same = known.find((k) => k.path === f.path && k.side === side && k.kind === f.kind && k.line_text === lineText && k.snippet === snippet);
      if (same && !OPEN.includes(same.status as FindingStatus)) {
        saved.kept++;
        saved.ids.push(null);
        continue;
      }

      const at = { line_from: f.from, line_to: f.to ?? f.from, title: f.title, text: f.text, ...detailOf(f), status: 'open', seen_sha: a.headSha };

      if (same) {
        const row = await tx
          .updateTable('pr_findings')
          .set({ ...at, updated_at: sql<string>`now()` })
          .where('id', '=', same.id)
          .returning(COLUMNS)
          .executeTakeFirstOrThrow();
        known.splice(known.indexOf(same), 1, row);
        saved.updated++;
        saved.ids.push(row.id);
        continue;
      }

      const row = await tx
        .insertInto('pr_findings')
        .values({ repo: a.repo, pr: a.pr, path: f.path, side, snippet, line_text: lineText, kind: f.kind, origin: a.origin, found_sha: a.headSha, ...at })
        .returning(COLUMNS)
        .executeTakeFirstOrThrow();
      known.push(row);
      saved.added++;
      saved.ids.push(row.id);
    }
  });

  if (saved.added || saved.updated) told(db, a.repo, a.pr);

  return saved;
}

// Shown before the review ended, and not in what it said at the end (#1470).
// One a person already resolved or talked about, or that an answer of the
// chat points to, stays. Says how many went.
export async function withdrawFindings(db: Db, a: { repo: string; pr: number; ids: string[] }): Promise<number> {
  const gone = await db
    .deleteFrom('pr_findings')
    .where('repo', '=', a.repo)
    .where('pr', '=', a.pr)
    .where('id', 'in', a.ids)
    .where('status', 'in', OPEN)
    .where('talked', '=', false)
    .where('id', 'not in', db.selectFrom('pr_finding_answers').select('finding_id'))
    .returning('id')
    .execute();
  if (gone.length) told(db, a.repo, a.pr);

  return gone.length;
}

// In the diff's order: by file, then line, then the order they were found in.
export async function listFindings(db: Db, repo: string, pr: number): Promise<StoredFinding[]> {
  const rows = await db
    .selectFrom('pr_findings')
    .select(COLUMNS)
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .orderBy('path')
    .orderBy('line_from')
    .orderBy('created_at')
    .execute();

  return rows.map(toFinding);
}

type Key = { repo: string; pr: number; id: string };

export async function getFinding(db: Db, k: Key): Promise<StoredFinding | null> {
  const row = await db.selectFrom('pr_findings').select(COLUMNS).where('id', '=', k.id).where('repo', '=', k.repo).where('pr', '=', k.pr).executeTakeFirst();

  return row ? toFinding(row) : null;
}

// Whether ronin's own review left on the PR a bug or a risk it couldn't fix,
// still there (#1450): on this head or on one before.
export async function hasUnfixed(db: Db, repo: string, pr: number): Promise<boolean> {
  const row = await db
    .selectFrom('pr_findings')
    .select('id')
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('origin', '=', 'run')
    .where('kind', 'in', ['bug', 'risk'])
    .where('severity', 'in', ['critical', 'important'])
    .where('status', 'in', OPEN)
    .limit(1)
    .executeTakeFirst();

  return Boolean(row);
}

// By a person. What marks the covered code isn't pending, and isn't resolved.
export async function resolveFinding(db: Db, k: Key & { by: string }): Promise<StoredFinding | null> {
  const row = await db
    .updateTable('pr_findings')
    .set({ status: 'resolved', resolved_by: k.by, resolved_at: sql<string>`now()`, updated_at: sql<string>`now()` })
    .where('id', '=', k.id)
    .where('repo', '=', k.repo)
    .where('pr', '=', k.pr)
    .where('kind', '!=', 'covered')
    .returning(COLUMNS)
    .executeTakeFirst();
  if (row) told(db, k.repo, k.pr);

  return row ? toFinding(row) : null;
}

// Open again: the next read places it on the head's diff, or leaves it stale.
export async function reopenFinding(db: Db, k: Key): Promise<StoredFinding | null> {
  const row = await db
    .updateTable('pr_findings')
    .set({ status: 'open', resolved_by: null, resolved_at: null, fixed_sha: null, updated_at: sql<string>`now()` })
    .where('id', '=', k.id)
    .where('repo', '=', k.repo)
    .where('pr', '=', k.pr)
    .where('status', 'in', ['resolved', 'fixed'])
    .returning(COLUMNS)
    .executeTakeFirst();
  if (row) told(db, k.repo, k.pr);

  return row ? toFinding(row) : null;
}

// A new head: each open or stale finding placed before it looks for its
// line in the new diff (anchor.ts, `place`). Found, it moves there and is
// open; not found, an open one goes stale at this head, the commit where
// its line changed. The resolved ones stay as they are. Says how many moved.
export async function reanchor(db: Db, a: { repo: string; pr: number; headSha: string; files: ChangedFile[] }): Promise<number> {
  const rows = await db
    .selectFrom('pr_findings')
    .select(COLUMNS)
    .where('repo', '=', a.repo)
    .where('pr', '=', a.pr)
    .where('status', 'in', OPEN)
    .where('seen_sha', '!=', a.headSha)
    .execute();
  if (!rows.length) return 0;

  const byPath = new Map(a.files.map((f) => [f.path, rowsOf(f.patch)]));
  // A file renamed since: its findings follow it to its new path.
  const renamed = new Map(a.files.flatMap((f) => (f.previousPath && f.previousPath !== f.path ? [[f.previousPath, f.path] as const] : [])));
  let changed = 0;
  for (const row of rows) {
    const path = byPath.has(row.path) ? row.path : (renamed.get(row.path) ?? row.path);
    const now = place({ side: row.side as FindingSide, lineFrom: row.line_from, lineTo: row.line_to, lineText: row.line_text }, byPath.get(path) ?? []);
    // Stale before and still not there: it stays stale since the commit where its line changed.
    if (!now && row.status === 'stale') continue;

    const set = now ? { path, line_from: now.lineFrom, line_to: now.lineTo, status: 'open' } : { status: 'stale' };
    await db
      .updateTable('pr_findings')
      .set({ ...set, seen_sha: a.headSha, updated_at: sql<string>`now()` })
      .where('id', '=', row.id)
      .where('seen_sha', '=', row.seen_sha)
      .execute();
    changed++;
  }

  if (changed) told(db, a.repo, a.pr);

  return changed;
}

// What an analysis of the new commits (#1149, part 4) says of the findings
// that were there: the ones a commit fixed, and the ones that still hold,
// some said again or placed again on the head's lines.
export interface FollowUp {
  fixed: string[];
  still: Array<{ id: string; from?: number; to?: number; snippet?: string; title?: string; text?: string }>;
}

// Of the open or stale ones only: a resolved one stays as it is. Says how many of each it changed.
export async function followUp(
  db: Db,
  a: { repo: string; pr: number; headSha: string; said: FollowUp; lineText: LineText },
): Promise<{ fixed: string[]; still: string[] }> {
  const done = { fixed: [] as string[], still: [] as string[] };
  const mine = (id: string) => db.updateTable('pr_findings').where('id', '=', id).where('repo', '=', a.repo).where('pr', '=', a.pr).where('status', 'in', OPEN);

  for (const id of new Set(a.said.fixed)) {
    const row = await mine(id)
      .set({ status: 'fixed', fixed_sha: a.headSha, resolved_at: sql<string>`now()`, seen_sha: a.headSha, updated_at: sql<string>`now()` })
      .returning('id')
      .executeTakeFirst();
    if (row) done.fixed.push(row.id);
  }

  for (const s of a.said.still) {
    if (done.fixed.includes(s.id)) continue;

    const known = await getFinding(db, { repo: a.repo, pr: a.pr, id: s.id });
    if (!known || !OPEN.includes(known.status)) continue;

    // Placed again: on a line of the head's diff, else where it was.
    const lineText = s.from === undefined ? null : a.lineText(known.path, known.side, s.from);
    const placed =
      lineText === null
        ? {}
        : {
            line_from: s.from!,
            line_to: s.to ?? s.from!,
            line_text: lineText,
            snippet: s.snippet && lineText.includes(s.snippet) ? s.snippet : null,
            status: 'open',
          };
    const row = await mine(s.id)
      .set({
        ...placed,
        ...(s.title ? { title: s.title } : {}),
        ...(s.text ? { text: s.text } : {}),
        seen_sha: a.headSha,
        updated_at: sql<string>`now()`,
      })
      .returning('id')
      .executeTakeFirst();
    if (row) done.still.push(row.id);
  }

  if (done.fixed.length || done.still.length) told(db, a.repo, a.pr);

  return done;
}
