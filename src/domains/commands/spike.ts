import { listOpenUnmanagedIssues, type Comment } from '@platform/github/github.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { issuesWithTableroCommands } from '@platform/commands/mentions.js';
import { findTrustedIssueCommands, parseExploreCommand, parsePrototypeCommand, parseSpecCommand, parseSpikeCommand } from './mentions.js';
import { log } from '@platform/logger.js';
import { getDb } from '@platform/db/db.js';
import { config } from '@platform/config/config.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { asIssueCommand } from '@platform/commands/mentions.js';
import { waitingWorkCommands, type Command } from '@platform/commands/store.js';

export interface SpikeCandidate {
  issueNumber: number;
  appName: string;
  instruction?: string;
  trigger: Comment[];
}

export interface SpecCandidate {
  issueNumber: number;
  appName: string;
  instruction?: string;
  trigger: Comment[];
}

export interface ExploreCandidate {
  // A GitHub issue of the repo; null for a work of another tracker (#501,
  // B7e), asked from the tablero.
  issueNumber: number | null;
  // `text`: what to look at besides what the issue asks for.
  work?: { key: string; ref: ExternalRef; text?: string };
  appName: string;
  maxFunctions?: number;
  trigger: Comment[];
}

export interface PrototypeCandidate {
  issueNumber: number;
  appName: string;
  instruction?: string;
  trigger: Comment[];
}

export interface IssueCommandCandidates {
  spikes: SpikeCandidate[];
  explores: ExploreCandidate[];
  specs: SpecCandidate[];
  prototypes: PrototypeCandidate[];
}

// Separate module from tick.ts (orchestrator) and github.ts (low-level `gh`
// layer) — same split as domains/review/external.ts and mentions.ts.
export async function findIssuesNeedingSpike(): Promise<SpikeCandidate[]> {
  return (await findIssueCommands()).spikes;
}

// A command is a comment, and a comment updates its issue: an issue nobody
// touched in this long has no new command. Far longer than a tick, so a
// few ticks that failed in a row still find it; one already handled is
// skipped anyway (processed-comments.ts).
const COMMAND_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

// /spike, /explore, /spec and /prototype, found in one
// pass over the open unmanaged issues updated lately: their comments are
// read one issue at a time.
// `only` narrows it to those issues, like findPrsNeedingReview's, however
// long ago they were updated: the event that names them just happened.
export async function findIssueCommands(only?: number[], now = Date.now()): Promise<IssueCommandCandidates> {
  const open = await listOpenUnmanagedIssues();
  // One asked from the tablero (#446) doesn't touch the issue on GitHub.
  const asked = new Set(only ? [] : await issuesWithTableroCommands(() => activeRepo().productRepo));
  const issues = only
    ? open.filter((issue) => only.includes(issue.number))
    : open.filter((issue) => now - Date.parse(issue.updatedAt) <= COMMAND_WINDOW_MS || asked.has(issue.number));
  const spikes: SpikeCandidate[] = [];
  const explores: ExploreCandidate[] = [];
  const specs: SpecCandidate[] = [];
  const prototypes: PrototypeCandidate[] = [];
  for (const issue of issues) {
    // Per-issue isolation: one flaky comment-listing call or malformed
    // comment must not throw out of the whole loop and zero out /spike for
    // every other candidate this tick — same reasoning as
    // findPrsNeedingReview's own per-PR try/catch.
    try {
      const { spike, explore, spec, prototype } = await findTrustedIssueCommands(issue.number);
      // Uses the first unprocessed command's params — the common case is
      // exactly one. A malformed command (missing app_name) has nothing
      // actionable to build a candidate from, so it's skipped rather than
      // escalated: /spike is advisory, not a task a human is waiting on the
      // way an assigned issue is.
      const parsedSpike = spike.length > 0 ? parseSpikeCommand(spike[0].body) : null;
      if (parsedSpike) spikes.push({ issueNumber: issue.number, appName: parsedSpike.appName, instruction: parsedSpike.instruction, trigger: spike });
      const parsedExplore = explore.length > 0 ? parseExploreCommand(explore[0].body) : null;
      if (parsedExplore) explores.push({ issueNumber: issue.number, ...parsedExplore, trigger: explore });
      const parsedSpec = spec.length > 0 ? parseSpecCommand(spec[0].body) : null;
      if (parsedSpec) specs.push({ issueNumber: issue.number, appName: parsedSpec.appName, instruction: parsedSpec.instruction, trigger: spec });
      const parsedPrototype = prototype.length > 0 ? parsePrototypeCommand(prototype[0].body) : null;
      if (parsedPrototype) prototypes.push({ issueNumber: issue.number, ...parsedPrototype, trigger: prototype });
    } catch (error) {
      log.error(`findIssueCommands: issue #${issue.number} falló al evaluar, se salta este tick`, error);
    }
  }
  return { spikes, explores, specs, prototypes };
}

// The /explore asked from the tablero on works of another tracker (#501,
// B7e): one candidate per work, its focus read from the tracker when the
// worker starts.
export async function findWorkExplores(repo: string): Promise<ExploreCandidate[]> {
  const db = getDb();
  if (!db) return [];
  const byWork = new Map<string, Command[]>();
  for (const c of await waitingWorkCommands(db, repo, ['explore'])) byWork.set(c.workId!, [...(byWork.get(c.workId!) ?? []), c]);

  const candidates: ExploreCandidate[] = [];
  for (const [workId, asked] of byWork) {
    const row = await db
      .selectFrom('works')
      .innerJoin('external_refs', (join) =>
        join.onRef('external_refs.entity_id', '=', 'works.id').on('external_refs.entity_type', '=', 'work').on('external_refs.kind', '=', 'work'),
      )
      .select(['works.key', 'external_refs.connection_id', 'external_refs.external_id'])
      .where('works.id', '=', workId)
      .executeTakeFirst();
    if (!row) {
      log.error(`explore: el trabajo ${workId} ya no está en el modelo; el pedido queda sin hacer`);
      continue;
    }
    const first = asked[0]!;
    candidates.push({
      issueNumber: null,
      work: {
        key: row.key ?? row.external_id,
        ref: { connectionId: row.connection_id, kind: 'work', id: row.external_id },
        ...(typeof first.args.text === 'string' && first.args.text ? { text: first.args.text } : {}),
      },
      appName: String(first.args.app ?? ''),
      trigger: asked.map((c) => asIssueCommand(c, config.githubLogin)),
    });
  }
  return candidates;
}
