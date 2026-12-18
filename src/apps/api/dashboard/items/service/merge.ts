import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import type { Check } from '@platform/integrations/contract/code.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { log } from '@platform/logger.js';
import { mergeReadiness, type MergeReadiness } from '@domains/develop/merge.js';
import { checksOfChange } from '@domains/model/repo-code.js';
import type { Discussion, ItemDetail, OpenPr, RepoGithub } from '../types.js';

// Whether the item's PR is ready to merge (#1081), for its list: from what
// the dashboard already read of the repo, without asking the integration
// for anything more. Merging it reads everything again (mergeAsPerson).

const STATES: Record<OpenPr['checks'][number]['outcome'], Check['state']> = { passed: 'success', failed: 'failure', pending: 'pending' };

// As a person reads it, where the base has no rule about reviews: an
// approval and nobody asking for changes.
function decisionOf(listed: OpenPr, pr: Discussion): OpenPr['reviewDecision'] {
  if (listed.reviewDecision !== '') return listed.reviewDecision;

  const standing = (pr.decisions ?? []).map((d) => d.state);
  if (standing.includes('CHANGES_REQUESTED')) return 'CHANGES_REQUESTED';

  return standing.includes('APPROVED') ? 'APPROVED' : '';
}

async function checksOf(repo: string, listed: OpenPr) {
  const checks = listed.checks.map((c) => ({ name: c.name, state: STATES[c.outcome] }));
  // Whether the repo runs CI only matters without any check of it.
  if (checks.some((c) => !c.name.startsWith('ronin/'))) return checksOfChange({ checks });

  const { code, project } = await codeOf(repo);

  return checksOfChange({ checks }, code.runsCi ? await code.runsCi(project) : true);
}

// null when there's no open PR to merge, or it can't be told.
export async function readinessOf(ctx: { entry: RepoEntry; gh?: RepoGithub; detail: ItemDetail }): Promise<MergeReadiness | null> {
  const { entry, gh } = ctx;
  const pr = ctx.detail.pr;
  const listed = pr?.state === 'OPEN' ? gh?.prs.find((p) => p.number === pr.number) : undefined;
  if (!gh || !pr || !listed?.headRefOid) return null;

  try {
    const status = {
      number: listed.number,
      state: 'OPEN' as const,
      reviewDecision: decisionOf(listed, pr),
      ...(await checksOf(entry.productRepo, listed)),
      mergeable: listed.mergeable === 'MERGEABLE',
      headRefName: listed.headRefName,
      headRefOid: listed.headRefOid,
      baseRefName: listed.baseRefName,
      isDraft: listed.isDraft,
      body: pr.body,
    };
    const heads = new Map(gh.prs.map((p) => [p.headRefName, p.number]));

    return await withActiveRepo(entry, () => mergeReadiness({ status, conflicting: listed.mergeable === 'CONFLICTING' }, heads));
  } catch (error) {
    log.error(`tablero: no se pudo saber si ${entry.productRepo}#${pr.number} está listo para mergear`, error);

    return null;
  }
}
