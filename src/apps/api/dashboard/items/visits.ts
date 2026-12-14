import type { Db } from '@platform/db/db.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { log } from '@platform/logger.js';
import { expirePersonFiles, personFiles, personOf } from './files.js';

// The head of a PR each person last saw in Archivos (#955): the one Archivos
// showed them last, with every commit, when they opened it or pressed
// Recargar. What changed since goes back to not viewed, as in GitHub, and
// the commit selector offers «Desde tu última visita».

// Keeps `headSha` as the one the person saw; the one they saw before, when
// it was another one, or null (the first visit, or nothing new since).
export async function visitPr(db: Db, login: string, repo: string, pr: number, headSha: string): Promise<string | null> {
  const before = await db
    .selectFrom('pr_visits')
    .select('head_sha')
    .where('login', '=', login)
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .executeTakeFirst();
  await db
    .insertInto('pr_visits')
    .values({ login, repo, pr, head_sha: headSha })
    .onConflict((oc) => oc.columns(['login', 'repo', 'pr']).doUpdateSet({ head_sha: headSha, visited_at: new Date().toISOString() }))
    .execute();

  return before && before.head_sha !== headSha ? before.head_sha : null;
}

export interface Visit {
  // The head seen before this visit, when there were commits since.
  since: string | null;
  // The files marked as viewed that changed since, now not viewed.
  unviewed: string[];
}

// The person sees `headSha` in Archivos: what they had marked as viewed and
// changed since their last visit goes back to not viewed. Unmarking is best
// effort: the visit counts even if the integration doesn't answer.
export async function visitFiles(db: Db, entry: RepoEntry, pr: number, login: string, headSha: string): Promise<Visit> {
  const repo = entry.productRepo;
  const since = await visitPr(db, login, repo, pr, headSha);
  if (!since) return { since: null, unviewed: [] };

  try {
    const code = await codeOf(repo);
    const viewedFiles = code.code.viewed;
    const as = viewedFiles ? await personOf(login, code) : null;
    if (!viewedFiles || !as) return { since, unviewed: [] };

    const [changed, mine] = await Promise.all([code.code.compareFiles(code.project, since, headSha), personFiles(login, repo, pr)]);
    const paths = new Set(changed.flatMap((f) => (f.previousPath ? [f.path, f.previousPath] : [f.path])));
    const changedViewed = mine.viewed.filter((path) => paths.has(path));
    const ref = code.change(pr);
    const done = await Promise.allSettled(changedViewed.map((path) => viewedFiles.setFileViewed(ref, as, path, false)));
    const unviewed = changedViewed.filter((_, i) => done[i]!.status === 'fulfilled');
    if (changedViewed.length) expirePersonFiles(login, repo, pr);

    return { since, unviewed };
  } catch (error) {
    log.info(`${repo}#${pr}: no se pudo ver qué cambió desde la última visita (${(error as Error).message.split('\n')[0]})`);

    return { since, unviewed: [] };
  }
}
