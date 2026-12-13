import { config } from '@platform/config/config.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { roninAssignable } from '@platform/github/assignable.js';
import { addIssueAssignees, createPullRequest } from '@platform/github/github.js';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { modelWrites } from '../model/writes.js';
import { setSpecPrState } from '../model/pr-flags.js';
import type { SpecSession } from './store.js';
import { workTargetOf } from './milestones.js';

// The spec's pull request (#772): a draft, from its branch to the repo's
// base, opened as the work's change when the model has the issue (its
// tracker's line on top, as a slice's), and handed to ronin in the model
// (#970), which is how the tick finds it approved (discoverAssignedSpecs).
// On GitHub it's also assigned to ronin's account, for people to see:
// nothing reads that.

export const PR_NOTE =
  'Para pedirle cambios a ronin, escríbele en la conversación del spec, en la pestaña Issue del tablero, o menciónalo aquí (o **Ajustar** en el tablero). Cuando esté listo, apruébalo: es la señal para que lo mergee y arranque las slices en el mismo issue.';

export async function openSpecPr(db: Db, session: SpecSession, input: { title: string; body: string }): Promise<{ number: number; url: string }> {
  const base = (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');
  const target = await workTargetOf(db, session);
  let opened: { number: number; url: string };
  if (target !== null) {
    opened = await modelWrites('spec').openWorkChange(target, { branch: session.branch, base, title: input.title, body: input.body, draft: true });
  } else {
    // An issue the model doesn't have (a repo without GitHub Issues as its tracker): the PR names it.
    const body = session.issueNumber !== null ? `Refs #${session.issueNumber}\n\n${input.body}` : input.body;
    const number = await createPullRequest({ head: session.branch, base, title: input.title, body, draft: true });
    opened = { number, url: `https://github.com/${activeRepo().productRepo}/pull/${number}` };
  }
  await setSpecPrState(db, session.repo, opened.number, 'ready');
  // A GitHub App can't be assigned (#610).
  if (roninAssignable())
    await addIssueAssignees(opened.number, [config.githubLogin]).catch((error) =>
      log.error(`spec ${session.issueKey}: no se pudo asignar a ronin el pull request #${opened.number}`, error),
    );

  return opened;
}
