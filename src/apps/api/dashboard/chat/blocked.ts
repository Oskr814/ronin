import { log } from '@platform/logger.js';
import { visibleRepos } from '@domains/access/visible.js';
import type { Access } from '@domains/access/types.js';
import { repoGithub } from '@apps/api/dashboard/items/github.js';
import type { ChatBlockView } from './types.js';

// Whether the work a conversation is about is blocked (#1085), as its
// page's head says it: the runner's record of why, or the model's block.
// The PR's and the epic's conversation are its issue's, which is among the
// items: they say it too.

export async function blockedOf(access: Access, repo: string | null, items: string[]): Promise<ChatBlockView | null> {
  if (repo === null || !items.length) return null;

  try {
    const entry = (await visibleRepos(access)).find((e) => e.productRepo === repo);
    const gh = entry ? await repoGithub(entry) : undefined;
    const issue = gh?.issues.find((i) => items.includes(i.id) && i.status === 'blocked');
    if (!gh || !issue) return null;
    // Kept by its number, or another tracker's work by its key (ENG-12), as the sidebar reads it.
    const record = gh.blocks[issue.number ?? issue.key];

    return {
      at: record?.at ?? issue.block?.at ?? null,
      reason: record?.reason ?? issue.block?.reason ?? null,
      cause: record?.cause ?? null,
      excerpt: record?.excerpt ?? null,
      ...(record?.checks?.length ? { checks: record.checks } : {}),
    };
  } catch (error) {
    // Unread, the conversation goes on without it: the page's head says it too.
    log.error(`chat: no se pudo leer si ${items.join(', ')} está bloqueado`, error);

    return null;
  }
}
