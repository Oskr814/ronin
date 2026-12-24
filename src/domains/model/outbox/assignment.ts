import { sql, type Kysely } from 'kysely';
import type { Database } from '@platform/db/schema.js';
import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { log } from '@platform/logger.js';
import type { AssignOutcome, WorkAssignment } from './types.js';

// A work's responsible as its assignee in the tracker (#1371), decided when
// the write goes out, over what the tracker shows then: an assignee ronin
// didn't put stays. What came of it is kept in the work's options
// (`assignment`): what the dashboard says, and what ronin may take off later.
// One the tracker refuses is logged, and never blocks the work.

export async function placeResponsible(
  issues: IssuesIntegration,
  p: { ref: ExternalRef; who: IdentityRef | null; ours?: IdentityRef | null },
): Promise<AssignOutcome> {
  try {
    const now = (await issues.get(p.ref)).assignee;
    const ours = now !== null && now.id === p.ours?.id;
    if (now && !ours) return { state: 'kept', placed: null };

    if (now?.id !== p.who?.id) await issues.assign(p.ref, p.who);

    return p.who ? { state: 'placed', placed: p.who } : { state: 'unknown', placed: null };
  } catch (error) {
    refused(error, `asignar ${p.ref.id}`);
    return { state: 'rejected', placed: p.ours ?? null };
  }
}

export async function takeResponsibleOff(issues: IssuesIntegration, p: { ref: ExternalRef; ours?: IdentityRef | null }): Promise<AssignOutcome> {
  try {
    const now = p.ours ? (await issues.get(p.ref)).assignee : null;
    if (now && now.id === p.ours?.id) await issues.assign(p.ref, null);
  } catch (error) {
    refused(error, `quitar el asignado de ${p.ref.id}`);
  }

  return { state: 'released', placed: null };
}

// A failure that may pass goes back to the outbox, to be sent again.
function refused(error: unknown, what: string): void {
  if (!(error instanceof IntegrationError) || error.retryable) throw error;
  log.error(`outbox: no se pudo ${what} en el tracker; el trabajo sigue igual`, error);
}

// The assignee ronin put on the work's issue, read when the write goes out.
export async function placedOn(db: Kysely<Database>, workId: string | null): Promise<IdentityRef | null> {
  if (!workId) return null;
  const row = await db.selectFrom('works').select('options').where('id', '=', workId).executeTakeFirst();

  return (row?.options as { assignment?: WorkAssignment } | undefined)?.assignment?.placed ?? null;
}

// Another responsible asked for meanwhile keeps waiting for their own write:
// of this one, only who is on the issue now.
export async function keepAssignment(trx: Kysely<Database>, workId: string, who: IdentityRef | null, outcome: AssignOutcome): Promise<void> {
  const row = await trx.selectFrom('works').select('options').where('id', '=', workId).forUpdate().executeTakeFirst();
  if (!row) return;

  const now = (row.options as { assignment?: WorkAssignment }).assignment;
  const placed = outcome.placed ? { placed: outcome.placed } : {};
  const waiting = now?.state === 'asked' && (outcome.state === 'released' || now.who?.id !== who?.id);
  let next: WorkAssignment | null;
  if (waiting) next = { state: 'asked', ...(now.who ? { who: now.who } : {}), ...placed };
  else if (outcome.state === 'released') next = null;
  else next = { state: outcome.state, ...(who ? { who } : {}), ...placed };

  await trx
    .updateTable('works')
    .set({ options: next ? sql<string>`options || ${JSON.stringify({ assignment: next })}::jsonb` : sql<string>`options - 'assignment'` })
    .where('id', '=', workId)
    .execute();
}
