import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { issueResource } from '@platform/locks/locks.js';
import { log } from '@platform/logger.js';
import { canLaunch } from '@platform/quotas/gate.js';
import { branchIdOf } from '@domains/model/stack.js';
import { switchWorkAgent } from '@domains/model/switch-agent.js';
import { agentsOfRepos } from '@domains/workspaces/repo-agents.js';
import { ActionError } from '../actions.js';
import { refNumbers } from '../detail.js';
import { expireItem } from '../freshness.js';
import { expireGithub } from '../github.js';
import { NO_ITEM } from '../routes/shared.js';
import type { IssueView, ItemRef, RepoGithub, Wake } from '../types.js';
import { mayAct, type Person } from './acts.js';
import { itemRef } from './context.js';

// The work an item is of: its own, or the one its part belongs to.
export function workOfItem(id: string, ref: ItemRef, gh: RepoGithub | undefined): IssueView | undefined {
  const works = gh?.issues ?? [];
  const pr = ref.kind === 'pr' ? ref.number : undefined;

  return (
    works.find((w) => w.id === id) ??
    works.find((w) => w.slices.some((s) => s.issue?.id === id || (pr !== undefined && s.prNumber === pr)) || (pr !== undefined && w.prs?.includes(pr)))
  );
}

// «Continuar con …» on a work whose agent is out of quota: the rest of it
// runs with another agent of its workspace, starting now.
export async function switchAgentFor(person: Person, id: string, agentId: string, wake?: Wake): Promise<{ agent: string }> {
  const ctx = await itemRef(person.access, id);
  if (!ctx) throw new DomainError(NO_ITEM.error, { status: 404 });
  const repo = ctx.entry.productRepo;
  mayAct(person, repo);

  const work = workOfItem(id, ctx.ref, ctx.gh);
  if (!work?.workId || work.undelegated) throw new ActionError('Este ítem no tiene un trabajo delegado.');

  const agent = (await agentsOfRepos([repo])).get(repo)?.find((a) => a.id === agentId);
  if (!agent) throw new ActionError('Ese agente ya no está en el workspace.');
  if (!(await canLaunch(agent.resource)).ok) throw new ActionError(`${agent.name} tampoco está disponible ahora.`);

  if (!(await switchWorkAgent(getDb(), work.workId, agent.id, person.session.login))) throw new DomainError(NO_ITEM.error, { status: 404 });
  log.info(`tablero: ${person.session.login} pasó ${work.key} a ${agent.name}`);

  expireItem(repo, refNumbers(ctx.ref), { files: false });
  expireGithub(repo);
  await wake?.(repo, [issueResource(work.number ?? branchIdOf(work.key))], ['issues']).catch((error) =>
    log.error(`tablero: no se pudo despertar ${work.key}; lo toma el próximo tick`, error),
  );

  return { agent: agent.name };
}
