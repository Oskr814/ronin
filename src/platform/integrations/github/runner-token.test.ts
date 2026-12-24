import { beforeEach, describe, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({ read: null as string | null, connection: null as object | null, config: { githubToken: 'gh-escribe', connectionsKey: 'k' } }));
const mint = vi.hoisted(() => vi.fn());
vi.mock('@platform/config/config.js', () => ({ config: at.config }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => null }));
vi.mock('./read-token.js', () => ({ mintReadToken: async () => at.read }));
vi.mock('../registry/credentials.js', () => ({
  workspaceOf: async () => ({ code_connection_id: '1' }),
  connectionRow: async () => at.connection,
  githubConnection: async () => null,
  openCredential: () => 'sellado',
}));
vi.mock('./app.js', () => ({
  appConfigOf: () => ({ appId: '1', slug: 'ronin', installationId: '2' }),
  appSecretsOf: () => ({ privateKey: 'pem' }),
  mintInstallationToken: mint,
}));

const { runnerGithubToken } = await import('./runner-token.js');

beforeEach(() => {
  Object.assign(at, { read: null, connection: null });
  at.config.githubToken = 'gh-escribe';
  mint.mockReset().mockResolvedValue({ token: 'gh-app-lee' });
});

describe('what a run on another machine reads GitHub with', () => {
  it("is a token that only reads that repo, with the workspace's App", async () => {
    at.connection = { integration: 'github', credential_kind: 'app', config: {} };

    const token = await runnerGithubToken('northwind/shoppingcart');

    expect(token).toEqual({ git: 'gh-app-lee', agent: 'gh-app-lee' });
    const { only } = mint.mock.calls[0][2];
    expect(only.repositories).toEqual(['shoppingcart']);
    expect(new Set(Object.values(only.permissions))).toEqual(new Set(['read']));
  });

  it("is git's alone with a personal token, never the agent's", async () => {
    at.connection = { integration: 'github', credential_kind: 'token', config: {} };

    expect(await runnerGithubToken('northwind/shoppingcart')).toEqual({ git: 'gh-escribe', agent: null });
  });

  it('fails without any', async () => {
    at.config.githubToken = '';

    await expect(runnerGithubToken('northwind/shoppingcart')).rejects.toThrow('no hay una credencial');
  });
});
