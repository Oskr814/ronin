import { markProcessed } from '@platform/state/processed-comments.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import type { Comment } from '@platform/commands/comment.js';
import { asIssueCommand, claimTableroMentions, isTableroMention, replyToAsker, settleTableroMention } from '@platform/commands/mentions.js';
import { waitingWorkCommands } from '@platform/commands/store.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import type { SpecCandidate } from '@platform/commands/candidates.js';
import { conversationUrl } from './milestones.js';

// A spec isn't written in the background any more (#772): it's a
// conversation with ronin in the issue's page, asked for from the tablero
// (domains/spec). A /spec written on GitHub, or one the tablero queued
// before, is answered with where to ask for it now.

// The link to it goes only to who asked from the tablero: on GitHub, what
// ronin writes doesn't point to it (#1347).
export function specMovedText(item: string, inTablero: boolean): string {
  const url = inTablero ? conversationUrl({ item }) : null;

  return `El spec ya no se escribe con \`/spec\`: ahora se conversa en la página del issue${url ? ` ([abrirla](${url}))` : ''}, con *Pedir un spec* en Acciones.`;
}

// A /spec on one of the repo's GitHub issues: answered once.
export async function answerSpecCandidate(candidate: SpecCandidate): Promise<void> {
  await answerSpec(candidate.trigger, `${activeRepo().productRepo}#${candidate.issueNumber}`, candidate.issueNumber);
}

// The /spec the tablero queued on works of another tracker before #772: answered once each.
export async function answerWorkSpecs(repo: string): Promise<void> {
  const db = getDb();
  const commands = await waitingWorkCommands(db, repo, ['spec']);
  for (const c of commands) await answerSpec([asIssueCommand(c, config.githubLogin)], repo, null);
}

async function answerSpec(trigger: Comment[], item: string, issueNumber: number | null): Promise<void> {
  const taken = await claimTableroMentions(trigger);
  for (const m of taken) {
    try {
      if (isTableroMention(m) || issueNumber !== null) await replyToAsker(issueNumber ?? 0, m, specMovedText(item, isTableroMention(m)));
      await (isTableroMention(m) ? settleTableroMention(m) : markProcessed(m));
    } catch (error) {
      log.error(`spec: no se pudo responder el /spec de ${item}`, error);
    }
  }
}
