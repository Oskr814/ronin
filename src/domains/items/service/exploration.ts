import { config } from '@platform/config/config.js';
import { listDecisions } from '@domains/knowledge/decisions.js';
import type { ExplorationReview } from '@domains/explorations/types.js';
import type { FindingDecision } from '@domains/knowledge/types.js';
import { listCommands, type Command } from '@platform/commands/store.js';
import type { Db } from '@platform/db/db.js';
import { getDb } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { visibleRepos, visibleRuns } from '@domains/access/visible.js';
import { HISTORY_DAYS, itemKey } from '@platform/agents/runs.js';
import { explorationReview, isExplorationPr } from '@domains/explorations/review.js';
import { repoGithub } from '../github.js';
import { itemRunKeys } from '../list.js';

// An open exploration PR of a repo in repos.json, with its findings. Null
// for anything else.
export async function explorationContext(access: Access, id: string) {
  const match = /^(.+)#(\d+)$/.exec(id);
  const entry = match && (await visibleRepos(access)).find((repo) => repo.productRepo === match[1]);
  if (!match || !entry) return null;
  const gh = await repoGithub(entry);
  const pr = gh?.prs.find((p) => p.number === Number(match[2]));
  if (!pr || !isExplorationPr(pr)) return null;
  const keys = itemRunKeys(id, gh);
  const changedSince = Math.max(
    0,
    ...(await visibleRuns(access, HISTORY_DAYS)).filter((run) => keys.includes(itemKey(run))).map((run) => Date.parse(run.endedAt ?? run.startedAt)),
  );
  return { entry, pr, review: await explorationReview(entry, pr, changedSince) };
}

// With the team's decisions kept in ronin (#446): `decisiones` (maybe
// empty), and the page decides there.
// `pedidos`: what was asked on its findings from the tablero, and ronin's answers.
export async function exploration(
  access: Access,
  id: string,
): Promise<(ExplorationReview & { ronin: string; decisiones?: FindingDecision[]; pedidos?: Command[] }) | null> {
  const ctx = await explorationContext(access, id);
  if (!ctx) return null;
  const db = getDb();
  return {
    ronin: config.githubLogin,
    ...ctx.review,
    ...(db
      ? {
          decisiones: await listDecisions(db, ctx.entry.productRepo, ctx.pr.number),
          pedidos: await explorationPedidos(db, ctx.entry.productRepo, ctx.pr.number),
        }
      : {}),
  };
}

// What was asked on an exploration PR from the tablero (#446): on its findings, and general.
export async function explorationPedidos(db: Db, repo: string, prNumber: number): Promise<Command[]> {
  return (await listCommands(db, repo, [prNumber], 200)).filter((c) => c.kind === 'ficha' || c.kind === 'explore-general').reverse();
}
