import type { Db } from '@platform/db/db.js';
import { GITHUB_VOCABULARY, vocabularyOf, type Vocabulary } from '@platform/integrations/registry/vocabulary.js';

// The words of each repo (#611): its changes as the code integration of its
// workspace names them, its issues as its issues integration does. A repo
// that isn't in a workspace yet, GitHub's.
export const githubVocabularies = (repos: string[]): Record<string, Vocabulary> => Object.fromEntries(repos.map((repo) => [repo, GITHUB_VOCABULARY]));

export async function repoVocabularies(db: Db, repos: string[]): Promise<Record<string, Vocabulary>> {
  const words = githubVocabularies(repos);
  if (!repos.length) return words;

  const rows = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .leftJoin('connections as code', 'code.id', 'workspaces.code_connection_id')
    .leftJoin('connections as issues', 'issues.id', 'workspaces.issues_connection_id')
    .select(['projects.repo', 'code.integration as code', 'issues.integration as issues'])
    .where('projects.repo', 'in', repos)
    .execute();
  for (const row of rows) words[row.repo] = vocabularyOf(row.code ?? 'github', row.issues ?? 'github');

  return words;
}
