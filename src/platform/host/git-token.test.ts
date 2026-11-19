import { afterEach, describe, expect, it } from 'vitest';
import { withActiveRepo } from '../agents/repo-context.js';
import { setIdentities } from '../integrations/registry/identities.js';
import { currentRepo } from '../agents/repo-context.js';
import { identityOf } from '../integrations/registry/identities.js';
import { localHost, setGitToken } from './host.js';

// #688: git reaches GitHub with the token of the repo's workspace, which `gh auth git-credential` reads from GH_TOKEN.
describe("git's GitHub token", () => {
  const ghToken = (env?: NodeJS.ProcessEnv) => localHost.exec('git', ['-c', 'alias.token=!echo "$GH_TOKEN"', 'token'], env ? { env } : {});
  const repo = (productRepo: string) => ({ productRepo, productRepoPath: '/tmp' });

  afterEach(() => {
    setIdentities([]);
    setGitToken(() => null);
  });

  it("is the repo's workspace's in its repo, the installation's outside, and the caller's when it set one", async () => {
    setIdentities([['contoso/contoso', { connectionId: '6', token: 'ghs_de_contoso', login: 'ronin-contoso[bot]' }]]);
    // As registry/boot.ts registers it.
    setGitToken(() => identityOf(currentRepo()?.productRepo)?.token);

    const inContoso = await withActiveRepo(repo('contoso/contoso'), () => ghToken());
    const inTienda = await withActiveRepo(repo('northwind/tienda'), () => ghToken({ ...process.env, GH_TOKEN: 'ghs_de_la_instalacion' }));
    const given = await withActiveRepo(repo('contoso/contoso'), () => ghToken({ ...process.env, GH_TOKEN: 'ghs_elegido' }));

    expect(inContoso.stdout.trim()).toBe('ghs_de_contoso');
    expect(inTienda.stdout.trim()).toBe('ghs_de_la_instalacion');
    expect(given.stdout.trim()).toBe('ghs_elegido');
  });
});
