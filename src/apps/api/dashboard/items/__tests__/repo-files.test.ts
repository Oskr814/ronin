import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';

// The repo's code integration is a fake one (#970), and the person sees one repository.
let fake = new FakeCode();
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async (repo: string) => ({ code: fake, project: { repo }, change: (n: number) => fake.changeRef({ repo }, n) }),
  personIdentity: async () => null,
}));
vi.mock('@domains/access/visible.js', () => ({ visibleRepos: async () => [{ productRepo: 'acme/product', productRepoPath: '/tmp/x' }] }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { MAX_CONTENT_BYTES, resetFilesCache } = await import('../files.js');
const { repoFilesRoutes } = await import('../routes/repo-files.js');

// Any file of the repository at a commit (#1146).

const PROJECT = { repo: 'acme/product' };
const app = new Hono().route('/api', repoFilesRoutes());
const sha = 'a'.repeat(40);

async function get(path: string, repo = 'acme/product') {
  const res = await app.request(`/api/repos/${repo}/files${path}`, {}, { access: {} });

  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const content = (path: string) => get(`/content?sha=${sha}&path=${encodeURIComponent(path)}`);

beforeEach(() => {
  resetFilesCache();
  fake = new FakeCode();
  const pushed = fake.world.push(PROJECT, 'main', {
    'README.md': '# Hola\n',
    'src/con espacio.ts': 'ñ\n',
    'logo.png': '\u0089PNG\0\0',
    'big.json': 'x'.repeat(MAX_CONTENT_BYTES + 1),
  });
  // The fake's commits aren't named as git's.
  fake.commits.set(sha, fake.commits.get(pushed)!);
  fake.branches.get(PROJECT.repo)!.set('main', sha);
});

describe('the files of a repository at a commit', () => {
  it('lists them all, once per commit', async () => {
    const reads = vi.spyOn(fake, 'treeAt');

    const first = await get(`?sha=${sha}`);
    await get(`?sha=${sha}`);

    expect(first).toEqual({ status: 200, body: { paths: ['README.md', 'big.json', 'logo.png', 'src/con espacio.ts'], more: false } });
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('gives one whole, in no pull request', async () => {
    const read = await content('src/con espacio.ts');

    expect(read).toEqual({ status: 200, body: { text: 'ñ\n' } });
  });

  it('says why a binary or a big one has no text, and does not download the big one', async () => {
    const reads = vi.spyOn(fake, 'fileAt');

    const binary = await content('logo.png');
    const large = await content('big.json');

    expect(binary.body).toEqual({ text: null, why: 'binary' });
    expect(large.body).toEqual({ text: null, why: 'large' });
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('is a 404 for a path that is not in the commit, without asking for it', async () => {
    const reads = vi.spyOn(fake, 'fileAt');

    const gone = await content('nada.ts');
    const outside = await content('../../otro/contents/.env');

    expect(gone).toEqual({ status: 404, body: { error: 'El archivo no está en ese commit' } });
    expect(outside.status).toBe(404);
    expect(reads).not.toHaveBeenCalled();
  });

  it('is a 404 for a repository the person does not see, and a 400 without a whole commit', async () => {
    const reads = vi.spyOn(fake, 'treeAt');

    const other = await get(`?sha=${sha}`, 'acme/secret');
    const otherFile = await get(`/content?sha=${sha}&path=README.md`, 'acme/secret');
    const branch = await get('?sha=main');

    expect([other.status, otherFile.status, branch.status]).toEqual([404, 404, 400]);
    expect(reads).not.toHaveBeenCalled();
  });

  it('does not keep a failed read', async () => {
    fake.failures.failNext('treeAt', new IntegrationError('transient', 'HTTP 502'));

    const failed = await get(`?sha=${sha}`);
    const again = await get(`?sha=${sha}`);

    expect([failed.status, again.status]).toEqual([502, 200]);
  });
});
