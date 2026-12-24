import { config } from '@platform/config/config.js';
import { mintReadToken } from './read-token.js';

// What a run on another machine reads GitHub with (#1340). With a GitHub
// App, the workspace's own or ronin's for reading, a token of an hour that
// only reads that repo: for git, and for the agent too. With a personal
// token there's only that one: git's, never the agent's.

// In the repo's context (withActiveRepo): config.githubToken is its workspace's.
export async function runnerGithubToken(repo: string): Promise<{ git: string; agent: string | null }> {
  const read = await mintReadToken(repo);
  if (read) return { git: read, agent: read };
  if (!config.githubToken) throw new Error(`no hay una credencial de GitHub para ${repo}`);

  return { git: config.githubToken, agent: null };
}
