import type { Comment } from '@platform/commands/comment.js';
import { openUnmanagedIssues } from '@domains/model/repo-issues.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { asIssueCommand, issuesWithTableroCommands, tableroIssueCommands } from '@platform/commands/mentions.js';
import { log } from '@platform/logger.js';
import { getDb } from '@platform/db/db.js';
import { config } from '@platform/config/config.js';
import { waitingWorkCommands, type Command } from '@platform/commands/store.js';
import type { SpikeCandidate, ExploreCandidate, SpecCandidate, PrototypeCandidate } from './types.js';

export interface IssueCommandCandidates {
  spikes: SpikeCandidate[];
  explores: ExploreCandidate[];
  specs: SpecCandidate[];
  prototypes: PrototypeCandidate[];
}

// What's asked from the tablero on an issue (#446) comes written as the
// command it was before #831 ("@ronin /spike backoffice revisa el checkout",
// platform/commands/mentions.ts's asIssueCommand): the kind, an app and an
// optional instruction. Null without the app: nothing to build a candidate from.
function parseCommand(body: string, kind: string): { appName: string; instruction?: string } | null {
  const match = body.match(new RegExp(`/${kind}\\s+(\\S+)(?:\\s+([\\s\\S]+))?`, 'i'));
  if (!match) return null;

  const instruction = match[2]?.trim();

  return { appName: match[1]!, ...(instruction ? { instruction } : {}) };
}

// /explore's instruction may start with how many functions to look at, ten at most.
function parseExplore(body: string): { appName: string; maxFunctions?: number } | null {
  const match = body.match(/\/explore\s+([\w.-]+)(?:\s+(\d+))?/i);
  if (!match) return null;

  const max = match[2] ? Number(match[2]) : undefined;

  return { appName: match[1]!, ...(max && max > 0 ? { maxFunctions: Math.min(max, 10) } : {}) };
}

// The kind a command was asked as: the first "/<kind>" of its body.
const kindOf = (c: Comment): string | undefined => c.body.match(/\/(spike|explore|spec|prototype)\b/i)?.[1]?.toLowerCase();

// Separate module from tick.ts (orchestrator) and github.ts (low-level `gh` layer).
export async function findIssuesNeedingSpike(): Promise<SpikeCandidate[]> {
  return (await findIssueCommands()).spikes;
}

// The spikes, explorations, specs and prototypes asked from the tablero on
// the repo's open unmanaged issues. `only` narrows it to those issues: the
// event that names them just happened.
export async function findIssueCommands(only?: number[]): Promise<IssueCommandCandidates> {
  const repo = activeRepo().productRepo;
  const asked = only ?? (await issuesWithTableroCommands(() => repo));
  const found: IssueCommandCandidates = { spikes: [], explores: [], specs: [], prototypes: [] };
  if (asked.length === 0) return found;

  const open = await openUnmanagedIssues(asked);
  for (const number of asked.filter((n) => open.has(n))) {
    // Per-issue isolation: one that fails must not leave out every other
    // candidate of this tick.
    try {
      const commands = await tableroIssueCommands(repo, number, config.githubLogin);
      const of = (kind: string) => commands.filter((c) => kindOf(c) === kind);
      // The first one's arguments: the common case is exactly one.
      const [spike, explore, spec, prototype] = [of('spike'), of('explore'), of('spec'), of('prototype')];
      // A spike only reads the code: its app is optional.
      if (spike[0]) {
        const { app, text } = spike[0];
        found.spikes.push({ issueNumber: number, ...(app ? { appName: app } : {}), ...(text ? { instruction: text } : {}), trigger: spike });
      }
      const parsedExplore = explore[0] ? parseExplore(explore[0].body) : null;
      if (parsedExplore) found.explores.push({ issueNumber: number, ...parsedExplore, trigger: explore });
      const parsedSpec = spec[0] ? parseCommand(spec[0].body, 'spec') : null;
      if (parsedSpec) found.specs.push({ issueNumber: number, ...parsedSpec, trigger: spec });
      const parsedPrototype = prototype[0] ? parseCommand(prototype[0].body, 'prototype') : null;
      if (parsedPrototype) found.prototypes.push({ issueNumber: number, ...parsedPrototype, trigger: prototype });
    } catch (error) {
      log.error(`findIssueCommands: issue #${number} falló al evaluar, se salta este tick`, error);
    }
  }

  return found;
}

// The /explore asked from the tablero on works of another tracker (#501,
// B7e): one candidate per work, its focus read from the tracker when the
// worker starts.
export async function findWorkExplores(repo: string): Promise<ExploreCandidate[]> {
  const db = getDb();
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
