import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startGithubSimulator, type RunningSimulator } from '@platform/integrations/github/simulator/server.js';
import { loadScript } from '@platform/integrations/claude/simulator/scripted/script.js';
import { loadSeed, seedWorld } from './world.js';

// The demo's world (#1018): demo/seed.json in the simulator, through its
// seeding API and its REST, as `demo-seed world` leaves it.

const DEMO_TOKEN = 'ghp_demo_ronin';

let root: string;
let gh: RunningSimulator;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ronin-demo-world-'));
  gh = await startGithubSimulator({ gitRoot: root, admin: true });
});

afterEach(async () => {
  await gh.stop();
  rmSync(root, { recursive: true, force: true });
});

async function rest<T>(path: string): Promise<T> {
  const res = await fetch(`${gh.url}${path}`, { headers: { authorization: `Bearer ${DEMO_TOKEN}` } });
  expect(res.status).toBe(200);

  return (await res.json()) as T;
}

describe('demo-seed world', () => {
  it('crea el repositorio, sus issues y el pull request con su hilo', async () => {
    const seed = loadSeed();
    const repo = seed.repo.fullName;

    await seedWorld(gh.url, seed, DEMO_TOKEN);

    const me = await rest<{ login: string }>('/user');
    const issues = await rest<Array<{ title: string; state: string; pull_request?: unknown; user: { login: string } }>>(
      `/repos/${repo}/issues?state=all&per_page=100`,
    );
    const pulls = await rest<Array<{ number: number; title: string; user: { login: string } }>>(`/repos/${repo}/pulls?state=all`);
    const comments = await rest<Array<{ path: string; body: string; user: { login: string } }>>(`/repos/${repo}/pulls/${pulls[0]!.number}/comments`);
    const readme = await rest<{ path: string }>(`/repos/${repo}/contents/README.md`);
    const onlyIssues = issues.filter((i) => !i.pull_request);
    expect(me.login).toBe('ronin-demo');
    expect(readme.path).toBe('README.md');
    expect(onlyIssues.map((i) => i.title).sort()).toEqual(seed.issues.map((i) => i.title).sort());
    expect(onlyIssues.filter((i) => i.state === 'closed')).toHaveLength(seed.issues.filter((i) => i.state === 'closed').length);
    expect(onlyIssues.find((i) => i.title === 'Agregar el filtro por estado')?.state).toBe('open');
    expect(pulls.map((p) => [p.title, p.user.login])).toEqual(seed.pulls.map((p) => [p.title, p.by]));
    expect(comments.map((c) => [c.path, c.body, c.user.login])).toEqual(seed.pulls[0]!.threads!.map((t) => [t.path, t.body, t.by]));
  });

  it('cada issue que sigue en flows existe y el repositorio tiene los archivos que cambia el claude guionado', () => {
    const seed = loadSeed();

    const then = seed.issues.map((i) => i.then).filter(Boolean);
    const script = loadScript();
    const changed = ['plan-slices', 'implement', 'fix-findings', 'live-edit'].flatMap((skill) => Object.keys(script[skill]?.files ?? {}));

    expect(then.sort()).toEqual(['comment', 'delegate', 'spec']);
    expect(seed.issues.find((i) => i.then === 'delegate')?.title).toBe('Agregar el filtro por estado');
    expect(changed.length).toBeGreaterThan(0);
    expect(changed.filter((path) => !(path in seed.repo.files))).toEqual([]);
    expect(seed.people.map((p) => p.login).sort()).toEqual(['ana', 'beto']);
  });

  it('una segunda vez lo dice y no crea nada más', async () => {
    const seed = loadSeed();
    const said: string[] = [];
    await seedWorld(gh.url, seed, DEMO_TOKEN);
    const before = await rest<unknown[]>(`/repos/${seed.repo.fullName}/issues?state=all&per_page=100`);

    await seedWorld(gh.url, seed, DEMO_TOKEN, (line) => said.push(line));

    const after = await rest<unknown[]>(`/repos/${seed.repo.fullName}/issues?state=all&per_page=100`);
    expect(after).toHaveLength(before.length);
    expect(said.at(-1)).toBe(`El repositorio ${seed.repo.fullName} ya estaba sembrado: no se vuelve a sembrar.`);
  });

  it('un repositorio sembrado a medias lo dice y no sigue', async () => {
    const seed = loadSeed();
    await seedWorld(gh.url, seed, DEMO_TOKEN);
    const pull = gh.sim.pullsOf(seed.repo.fullName, seed.pulls[0]!.branch)[0]!;
    gh.sim.repo(seed.repo.fullName).items.delete(pull.number);

    const seeding = seedWorld(gh.url, seed, DEMO_TOKEN);

    await expect(seeding).rejects.toThrow(/a medias/);
  });

  it('sin el token de ronin-demo no siembra nada', async () => {
    const seed = loadSeed();

    const seeding = seedWorld(gh.url, seed, '');

    await expect(seeding).rejects.toThrow(/RONIN_DEMO_TOKEN/);
    expect(gh.sim.repos.has(seed.repo.fullName)).toBe(false);
  });
});
