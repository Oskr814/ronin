import { mentionsIn } from '@platform/actions/mention.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { log } from '@platform/logger.js';

// Whom a text mentions and won't hear of it (#1198): the integration says
// nothing when the account can't see the repository, so the card does.
// Unread, the text goes out all the same.
export async function unreachedBy(repo: string, text: string): Promise<string[]> {
  const mentioned = mentionsIn(text);
  if (!mentioned.length) return [];

  try {
    const { code, project } = await codeOf(repo);
    const missed = (await code.unreachable?.(project, mentioned)) ?? [];

    return missed.map((login) => `@${login} no tiene acceso a ${repo}: la mención no le llega.`);
  } catch (error) {
    log.error(`chat: no se pudo ver a quién le llega una mención en ${repo}`, error);

    return [];
  }
}
