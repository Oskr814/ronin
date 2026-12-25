import { join } from 'node:path';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { removeWorktreeDir } from '@platform/git/worktree.js';
import { host } from '@platform/host/host.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { log } from '@platform/logger.js';
import { isQuotaWait, logQuotaWait } from '@platform/quotas/gate.js';
import { failOrder, getGroup, noteWorker, saveOrder } from '@domains/model/groups/store.js';
import type { WorkGroup } from '@domains/model/groups/types.js';
import { projectById, type StoredProject } from '@domains/model/projects/store.js';
import { parseOrder } from './parse.js';
import { orderTask } from './prompts.js';

// Works out what each issue of a group needs from the others (#1146): a
// read-only agent reads what they ask for and the code, all of them at
// once. What the tracker says is on the group already.

// Its number, once it's worked out: the API starts the ones that don't wait.
export const ORDER_EVENT = 'work-order';

const BODY_MAX = 6000;
const OTHERS_MAX = 60;

// A detached checkout of the base branch, of its own.
async function checkout(n: number): Promise<string> {
  const repo = activeRepo();
  const dir = join(repo.worktreeBasePath, `order-${n}`);
  if (await host().fs.exists(dir)) await removeWorktreeDir(dir, 'order');

  await host().fs.mkdir(repo.worktreeBasePath, { recursive: true });
  await host()
    .exec('git', ['fetch', 'origin'], { cwd: repo.productRepoPath })
    .catch(() => {});
  await host().exec('git', ['worktree', 'add', '--detach', dir, repo.worktreeBaseRef ?? config.worktreeBaseRef], { cwd: repo.productRepoPath });

  return dir;
}

const shown = (work: ExternalWork) => ({
  key: work.key,
  title: work.title,
  description: work.body.length > BODY_MAX ? `${work.body.slice(0, BODY_MAX)}…` : work.body,
});

// The group's issues whole, and the project's others that go on in ronin:
// one of the group may need one of those, which aren't ordered.
async function issuesFor(group: WorkGroup, project: StoredProject): Promise<{ group: ExternalWork[]; others: ExternalWork[] }> {
  const tracker = await connectionRegistry().resolve(project.connectionId, 'issues');
  const works = await tracker.projects!.works({ connectionId: project.connectionId, kind: 'project', id: project.externalId });
  const mine = new Set(group.items.map((i) => i.externalId));
  const going = new Set(await goingOn(project));

  return {
    group: works.filter((w) => mine.has(w.ref.id)),
    others: works.filter((w) => !mine.has(w.ref.id) && w.status === 'open' && going.has(w.ref.id)).slice(0, OTHERS_MAX),
  };
}

async function goingOn(project: StoredProject): Promise<string[]> {
  const rows = await getDb()
    .selectFrom('works')
    .innerJoin('external_refs as ref', (join) => join.onRef('ref.entity_id', '=', 'works.id').on('ref.entity_type', '=', 'work').on('ref.kind', '=', 'work'))
    .select('ref.external_id')
    .where('ref.connection_id', '=', project.connectionId)
    .where('works.state', 'in', ['ready', 'in_progress', 'in_review'])
    .execute();

  return rows.map((r) => r.external_id);
}

// Inside withActiveRepo, for a group still `reading`. Never throws: a
// failure leaves it `failed`, for a person to say how to go on.
export async function readOrder(n: number): Promise<void> {
  const db = getDb();
  const group = await getGroup(db, n);
  if (!group || group.state !== 'reading') return;

  const outDir = join(activeRepo().worktreeBasePath, `order-${n}-out`);
  let dir: string | undefined;
  try {
    const project = await projectById(db, group.projectId);
    if (!project) return;

    const issues = await issuesFor(group, project);
    await host().fs.rm(outDir, { recursive: true, force: true });
    await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
    await host().fs.mkdir(outDir, { mode: 0o700 });
    const issuesPath = join(outDir, 'issues.json');
    const content = { group: issues.group.map(shown), others: issues.others.map(shown) };
    await host().fs.writeFile(issuesPath, JSON.stringify(content, null, 2), { mode: 0o600 });
    dir = await checkout(n);
    const outputPath = join(outDir, 'result.json');

    await runAgentTask(orderTask({ number: n, checkoutDir: dir, issuesPath, outputPath, count: issues.group.length, said: group.said }));

    const { waits, dropped } = parseOrder(await host().fs.readFile(outputPath, 'utf8'), {
      group: issues.group.map((w) => ({ id: w.ref.id, key: w.key })),
      others: issues.others.map((w) => ({ id: w.ref.id, key: w.key })),
      said: Boolean(group.said),
    });
    if (dropped.length) log.info(`orden: del grupo ${n} quedó fuera ${dropped.join('; ')}`);
    await saveOrder(db, n, waits);
    log.info(`orden: grupo ${n} listo, ${waits.length} dependencia(s) entre ${group.items.length} issues`);
  } catch (error) {
    // Without quota it isn't a failure: the tick launches it again once it's back.
    if (isQuotaWait(error)) {
      logQuotaWait(`orden: el grupo ${n}`, error);
      await noteWorker(db, n, null).catch((e) => log.error(`orden: no se pudo dejar el grupo ${n} esperando la cuota`, e));
      return;
    }
    log.error(`orden: no se pudo revisar el grupo ${n}`, error);
    await failOrder(db, n, (error as Error).message.split('\n')[0]!.slice(0, 300)).catch((e) =>
      log.error(`orden: no se pudo guardar la falla del grupo ${n}`, e),
    );
  } finally {
    if (dir) await removeWorktreeDir(dir, 'order').catch(() => {});
    await host()
      .fs.rm(outDir, { recursive: true, force: true })
      .catch(() => {});
  }
}
