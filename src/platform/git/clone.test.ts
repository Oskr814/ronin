import { afterEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ exec: [] as Array<{ args: readonly string[]; env?: NodeJS.ProcessEnv }>, there: false, fail: false }));
vi.mock('../host/host.js', () => ({
  host: () => ({
    fs: { exists: async () => calls.there, mkdir: async () => undefined },
    exec: async (_file: string, args: readonly string[], opts: { env?: NodeJS.ProcessEnv } = {}) => {
      calls.exec.push({ args, env: opts.env });
      if (calls.fail) throw new Error('Repository not found');
      return { stdout: '', stderr: '' };
    },
  }),
}));
vi.mock('../config/config.js', () => ({ defaultGithubToken: () => 'ghs_de_la_instalacion' }));

const { cloneIfMissing, ensureCloned } = await import('./clone.js');
const { setIdentities } = await import('../integrations/registry/identities.js');

afterEach(() => {
  calls.exec = [];
  calls.there = false;
  calls.fail = false;
  setIdentities([]);
});

// #688: a repo of a workspace with its own GitHub is cloned with it; the installation's can't see it.
describe('cloneIfMissing', () => {
  it("clones with the repo's workspace token, by the environment and never in the command", async () => {
    setIdentities([['contoso/contoso', { connectionId: '6', token: 'ghs_de_contoso', login: 'ronin-contoso[bot]' }]]);

    await cloneIfMissing('contoso/contoso', '/repos/contoso/contoso/repo');

    expect(calls.exec[0].env?.RONIN_CLONE_TOKEN).toBe('ghs_de_contoso');
    expect(calls.exec[0].args.join(' ')).not.toContain('ghs_');
    expect(calls.exec[0].args).toContain('https://github.com/contoso/contoso.git');
  });

  it("clones with the installation's a repo without a GitHub of its own, and leaves one already there", async () => {
    await cloneIfMissing('northwind/tienda', '/repos/northwind/tienda/repo');
    calls.there = true;
    const again = await cloneIfMissing('northwind/tienda', '/repos/northwind/tienda/repo');

    expect(calls.exec).toHaveLength(1);
    expect(calls.exec[0].env?.RONIN_CLONE_TOKEN).toBe('ghs_de_la_instalacion');
    expect(again).toBe('there');
  });
});

describe('ensureCloned', () => {
  it('says the pass waits when the repo still cannot be cloned', async () => {
    calls.fail = true;

    const cloned = await ensureCloned('contoso/contoso', '/repos/contoso/contoso/repo');

    expect(cloned).toBe(false);
  });
});
