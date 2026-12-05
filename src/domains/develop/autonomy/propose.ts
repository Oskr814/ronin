import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { proposalFacts, scopeOf, type TechnicalProposal } from '@platform/agents/scope.js';
import { readZones } from '@platform/agents/zones.js';
import { repoAppPaths } from '@domains/runtime/manifest.js';
import type { WorkTechnical } from '@domains/model/types.js';
import { appOf } from './outcomes.js';

// The technical proposal of any work (#839), as a portal request's: what
// a run plans to touch before the code, the scope the rules give it over
// the zones of the base branch, and the app most of its files fall in.
// The level of that app and scope is what the work's autonomy reads.
export async function estimateWork(proposal: TechnicalProposal, at = new Date()): Promise<WorkTechnical> {
  const entry = activeRepo();
  const [zones, appPaths] = await Promise.all([readZones(entry.productRepoPath, entry.worktreeBaseRef ?? config.worktreeBaseRef), repoAppPaths(entry)]);

  return { proposal, estimate: scopeOf(proposalFacts(proposal), zones), app: appOf(proposal.files, appPaths), at: at.toISOString() };
}
