import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startGithubSimulator, type RunningSimulator } from '@platform/integrations/github/simulator/server.js';
import { personalFile, personalIdentity, roninMode } from './personal.js';

describe('roninMode', () => {
  it('is team when unset, as every installation until now', () => {
    const modes = [roninMode(undefined), roninMode(''), roninMode('personal')];

    expect(modes).toEqual(['team', 'team', 'personal']);
  });

  it('refuses anything else', () => {
    const read = () => roninMode('solo');

    expect(read).toThrow(/RONIN_MODE inválido/);
  });
});

describe('the identity personal mode derives from the dev token', () => {
  let gh: RunningSimulator;
  let dataDir: string;
  const userCalls = () => gh.sim.requests.filter((r) => r.path === '/user').length;

  beforeEach(async () => {
    gh = await startGithubSimulator();
    dataDir = await mkdtemp(join(tmpdir(), 'ronin-personal-'));
  });

  afterEach(async () => {
    await gh.stop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("takes the login from the token and keeps it, readable only by ronin's user, without the token", async () => {
    const { token } = gh.sim.addUser('ana');

    const identity = await personalIdentity({ token, dataDir, apiUrl: gh.url });
    const saved = await readFile(personalFile(dataDir), 'utf8');

    expect(identity.login).toBe('ana');
    expect(identity.sessionSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(saved).not.toContain(token);
    expect((await stat(personalFile(dataDir))).mode & 0o777).toBe(0o600);
  });

  it('asks GitHub once: the next processes read what was kept', async () => {
    const { token } = gh.sim.addUser('ana');
    const first = await personalIdentity({ token, dataDir, apiUrl: gh.url });

    const again = await personalIdentity({ token, dataDir, apiUrl: gh.url });

    expect(again).toEqual(first);
    expect(userCalls()).toBe(1);
  });

  it('reads the login again when the token changes, and keeps the session secret', async () => {
    const ana = gh.sim.addUser('ana');
    const beto = gh.sim.addUser('beto');
    const first = await personalIdentity({ token: ana.token, dataDir, apiUrl: gh.url });

    const next = await personalIdentity({ token: beto.token, dataDir, apiUrl: gh.url });

    expect(next).toEqual({ login: 'beto', sessionSecret: first.sessionSecret });
  });

  it('with the login given, asks GitHub nothing, and remembers it without one', async () => {
    const given = await personalIdentity({ login: 'ana', dataDir, apiUrl: gh.url });

    const later = await personalIdentity({ dataDir, apiUrl: gh.url });

    expect(given.login).toBe('ana');
    expect(later).toEqual(given);
    expect(userCalls()).toBe(0);
  });

  it('without a login or a token, says how to start it', async () => {
    const reading = personalIdentity({ dataDir, apiUrl: gh.url });

    await expect(reading).rejects.toThrow('scripts/local.sh');
  });

  it('fails at startup with a token GitHub does not know', async () => {
    const reading = personalIdentity({ token: 'ghp_nadie', dataDir, apiUrl: gh.url });

    await expect(reading).rejects.toThrow(/no se pudo saber de quién es RONIN_GITHUB_TOKEN/);
  });
});
