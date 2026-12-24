import { beforeEach, describe, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({ read: null as string | null, config: { githubToken: 'gh-escribe' } }));
vi.mock('@platform/config/config.js', () => ({ config: at.config }));
vi.mock('./read-token.js', () => ({ mintReadToken: async () => at.read }));

const { runnerGithubToken } = await import('./runner-token.js');

beforeEach(() => {
  at.read = null;
  at.config.githubToken = 'gh-escribe';
});

describe('what a run on another machine reads GitHub with', () => {
  it('is the read token with an App, for git and for the agent', async () => {
    at.read = 'gh-app-lee';

    expect(await runnerGithubToken('northwind/shoppingcart')).toEqual({ git: 'gh-app-lee', agent: 'gh-app-lee' });
  });

  it("is git's alone with a personal token, never the agent's", async () => {
    expect(await runnerGithubToken('northwind/shoppingcart')).toEqual({ git: 'gh-escribe', agent: null });
  });

  it('fails without any', async () => {
    at.config.githubToken = '';

    await expect(runnerGithubToken('northwind/shoppingcart')).rejects.toThrow('no hay una credencial');
  });
});
