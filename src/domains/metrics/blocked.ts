import { sql } from 'kysely';
import { getDb, type Db } from '@platform/db/db.js';

// The blocks of ronin's works in the model (#839): what Métricas counts and
// groups by its cause, and what tells whether ronin finished a work without
// blocking. Only the ones that stop ronin and wait for a person: not a
// quota (it comes back by itself), a work without a responsible (the
// import's) or an issue closed outside (it waits for its PR).

export interface RoninBlock {
  repo: string;
  // The work's key in its tracker: owner/repo#552, ENG-12.
  key: string | null;
  // What Métricas shows it under.
  cause: string;
  at: string;
  // Still waiting for a person: the work shows as blocked (#970, it was
  // the ronin:blocked label).
  open: boolean;
}

const COUNTED = ['labeled', 'write_failed', 'write_expired'];

// What each cause is called in Métricas, in the words of docs/BLOCKING.md.
const CAUSE_NAME: Record<string, string> = {
  needs_info: 'Falta información',
  review_not_converging: 'Review que no converge',
  checks_never_reported: 'CI que nunca termina',
  checks_failing: 'E2E que no converge',
  same_failure: 'E2E que no converge',
  not_converging: 'E2E que no converge',
  base_not_root: 'Stack sin retarget',
  empty_checklist: 'Plan vacío o partes huérfanas',
  orphan_task: 'Plan vacío o partes huérfanas',
  exception: 'Errores repetidos',
};

export function causeName(reason: string, cause: string | null): string {
  if (cause) return CAUSE_NAME[cause] ?? 'Otro';
  // A write to the tracker that failed: the outbox's.
  if (reason !== 'labeled') return 'Escritura en el tracker que falla';

  // A block a person put (it was ronin:blocked by hand), or one ronin put before it said why.
  return 'Sin motivo registrado';
}

// The blocks of the works of these repos, all of them: the period is cut
// where they're counted. A change's is its work's.
export async function listRoninBlocks(repos: string[], db: Db = getDb()): Promise<RoninBlock[]> {
  if (!repos.length) return [];

  const rows = await sql<{ repo: string; key: string | null; reason: string; cause: string | null; created_at: Date; resolved_at: Date | null }>`
    select p.repo, w.key, b.reason, b.cause, b.created_at, b.resolved_at
    from blocks b
    left join changes c on b.entity_type = 'change' and c.id = b.entity_id
    join works w on w.id = case when b.entity_type = 'work' then b.entity_id else c.work_id end
    join projects p on p.id = w.project_id
    where p.repo in (${sql.join(repos)}) and b.reason in (${sql.join(COUNTED)})
    order by b.created_at`.execute(db);

  return rows.rows.map((r) => ({
    repo: r.repo,
    key: r.key,
    cause: causeName(r.reason, r.cause),
    at: new Date(r.created_at).toISOString(),
    open: r.resolved_at === null,
  }));
}
