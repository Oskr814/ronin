import { config } from '@platform/config/config.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { roninAssignable } from '@platform/github/assignable.js';
import { addIssueAssignees, createPullRequest } from '@platform/github/github.js';
import type { Db } from '@platform/db/db.js';
import { modelWrites } from '../model/writes.js';
import type { WorkTarget } from '../model/keys.js';
import type { SpecSession } from './store.js';

// The spec's pull request (#772): a draft, from its branch to the repo's
// base, opened as the work's change when the model has the issue (its
// tracker's line on top, as a slice's), and assigned to ronin, which is
// how the tick finds it approved (discoverAssignedSpecs) — as the /spec
// before it did.

export const PR_NOTE =
  'Para pedirle cambios a ronin, escríbele en la conversación del spec, en la pestaña Issue del tablero, o menciónalo aquí (o **Ajustar** en el tablero). Cuando esté listo, apruébalo: es la señal para que lo mergee y arranque las slices en el mismo issue.';

async function targetOf(db: Db, session: SpecSession): Promise<WorkTarget | null> {
  if (!session.workId) return null;
  if (session.issueNumber !== null) return session.issueNumber;
  const ref = await db
    .selectFrom('external_refs')
    .select(['connection_id', 'external_id'])
    .where('entity_type', '=', 'work')
    .where('kind', '=', 'work')
    .where('entity_id', '=', session.workId)
    .executeTakeFirst();

  return ref ? { connectionId: ref.connection_id, kind: 'work', id: ref.external_id } : null;
}

export async function openSpecPr(db: Db, session: SpecSession, input: { title: string; body: string }): Promise<{ number: number; url: string }> {
  const base = (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');
  const target = await targetOf(db, session);
  let opened: { number: number; url: string };
  if (target !== null) {
    opened = await modelWrites('spec').openWorkChange(target, { branch: session.branch, base, title: input.title, body: input.body, draft: true });
  } else {
    // An issue the model doesn't have (a repo without GitHub Issues as its tracker): the PR names it.
    const body = session.issueNumber !== null ? `Refs #${session.issueNumber}\n\n${input.body}` : input.body;
    const number = await createPullRequest({ head: session.branch, base, title: input.title, body, draft: true });
    opened = { number, url: `https://github.com/${activeRepo().productRepo}/pull/${number}` };
  }
  // A GitHub App can't be assigned (#610): its spec PRs are found by their author.
  if (roninAssignable()) await addIssueAssignees(opened.number, [config.githubLogin]);

  return opened;
}
