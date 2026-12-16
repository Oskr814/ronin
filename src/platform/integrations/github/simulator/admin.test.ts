import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startGithubSimulator, type RunningSimulator } from './server.js';

// The simulator as a service (#1018): the seeding API under /_sim/ (only with
// admin) and the web pages a browser opens.

const REPO = 'northwind/shoppingcart';
const run = promisify(execFile);
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };

let root: string;
let work: string;
let gh: RunningSimulator;

async function start(admin: boolean, webUrl?: string) {
  gh = await startGithubSimulator({ gitRoot: root, admin, ...(webUrl ? { webUrl } : {}) });
}

function post(path: string, body: unknown) {
  return fetch(`${gh.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ronin-sim-admin-'));
  work = mkdtempSync(join(tmpdir(), 'ronin-sim-admin-work-'));
});

afterEach(async () => {
  await gh?.stop();
  rmSync(root, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});

describe('simulador de GitHub: API de siembra', () => {
  it('crea un repositorio con archivos y un clone por /git/ lo trae', async () => {
    await start(true);

    const created = await post('/_sim/repos', { fullName: REPO, files: { 'README.md': '# Tienda\n' } });
    const { sha } = (await created.json()) as { sha: string };
    await run('git', ['clone', '--quiet', `${gh.url}/git/${REPO}.git`, join(work, 'repo')], { env });

    expect(created.status).toBe(200);
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(readFileSync(join(work, 'repo', 'README.md'), 'utf8')).toBe('# Tienda\n');
  });

  it('con requiredApprovals, protege la rama principal con esas aprobaciones', async () => {
    await start(true);

    const created = await post('/_sim/repos', { fullName: REPO, files: { 'README.md': 'a' }, requiredApprovals: 1 });
    const wrong = await post('/_sim/repos', { fullName: 'acme/otra', files: { 'README.md': 'a' }, requiredApprovals: -1 });

    expect(created.status).toBe(200);
    expect(gh.sim.repo(REPO).protection.get('main')?.requiredApprovals).toBe(1);
    expect(wrong.status).toBe(422);
  });

  it('crea un usuario con su token y un commit en una rama', async () => {
    await start(true);
    await post('/_sim/repos', { fullName: REPO, files: { 'README.md': 'a' } });

    const user = await post('/_sim/users', { login: 'ana', token: 'ghp_demo', permission: 'read' });
    const commit = await post(`/_sim/repos/${REPO}/commits`, { branch: 'feature', files: { 'src/a.ts': 'x' }, message: 'Agrega a' });
    const me = await fetch(`${gh.url}/user`, { headers: { authorization: 'Bearer ghp_demo' } });

    expect(await user.json()).toEqual({ token: 'ghp_demo' });
    expect(commit.status).toBe(200);
    expect(gh.sim.repo(REPO).branches.has('feature')).toBe(true);
    expect(((await me.json()) as { login: string }).login).toBe('ana');
  });

  it('un repositorio que ya existe da 409 y no apila commits', async () => {
    await start(true);
    await post('/_sim/repos', { fullName: REPO, files: { 'README.md': 'a' } });

    const again = await post('/_sim/repos', { fullName: REPO, files: { 'README.md': 'b' } });
    const body = (await again.json()) as { message: string };

    expect(again.status).toBe(409);
    expect(body.message).toContain(REPO);
  });

  it('un repositorio cuyo directorio ya está en gitRoot da 409', async () => {
    await start(true);
    await post('/_sim/repos', { fullName: REPO, files: { 'README.md': 'a' } });
    await gh.stop();
    expect(existsSync(join(root, `${REPO}.git`))).toBe(true);

    await start(true);
    const again = await post('/_sim/repos', { fullName: REPO, files: { 'README.md': 'b' } });

    expect(again.status).toBe(409);
  });

  it.each(['../x', '..', '.', 'a/..', './b', '.x/y', 'a/.git', 'a b/c'])('rechaza el nombre %s y no crea nada fuera de gitRoot', async (fullName) => {
    await start(true);

    const res = await post('/_sim/repos', { fullName, files: { 'README.md': 'a' } });

    expect(res.status).toBe(422);
    expect(existsSync(join(root, '..', 'x.git'))).toBe(false);
  });

  it('sin admin, /_sim/ no existe', async () => {
    await start(false);

    const res = await post('/_sim/repos', { fullName: REPO, files: {} });

    expect(res.status).toBe(404);
  });
});

describe('simulador de GitHub: páginas web', () => {
  it('muestra un pull request en HTML, escapando el texto', async () => {
    await start(false, 'http://localhost:3961');
    const { token } = gh.sim.addUser('ana');
    gh.sim.addRepo(REPO, { files: { 'README.md': '# <b>Tienda</b>\n' } });
    gh.sim.addRepo('northwind/other');
    const ana = gh.sim.user('ana');
    gh.sim.push(REPO, 'feature');
    const pull = gh.sim.createPull(REPO, ana, { title: 'Agrega <script>alert(1)</script>', head: 'feature', base: 'main' });

    const res = await fetch(`${gh.url}/${REPO}/pull/${pull.number}`);
    const html = await res.text();

    expect(token).toBeTruthy();
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(html).toContain('Agrega &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('GitHub simulado de la demo de ronin');
  });

  it('muestra el repositorio, un archivo y un commit sin tapar la API REST', async () => {
    await start(false);
    const { token } = gh.sim.addUser('ana');
    const repo = gh.sim.addRepo(REPO, { files: { 'README.md': '# <b>Tienda</b>\n', 'src/a.ts': 'let a = 1 < 2;\n' } });
    const sha = repo.branches.get('main')!;

    const home = await (await fetch(`${gh.url}/${REPO}`)).text();
    const blob = await (await fetch(`${gh.url}/${REPO}/blob/main/src/a.ts`)).text();
    const commit = await fetch(`${gh.url}/${REPO}/commit/${sha}`);
    const missing = await fetch(`${gh.url}/${REPO}/pull/99`);
    const rest = await fetch(`${gh.url}/repos/${REPO}`, { headers: { authorization: `Bearer ${token}` } });

    expect(home).toContain('&lt;b&gt;Tienda&lt;/b&gt;');
    expect(blob).toContain('let a = 1 &lt; 2;');
    expect(commit.status).toBe(200);
    expect(missing.status).toBe(404);
    expect(rest.headers.get('content-type')).toContain('application/json');
  });

  it('los enlaces html_url usan webUrl', async () => {
    await start(false, 'http://localhost:3961');
    const { token } = gh.sim.addUser('ana');
    gh.sim.addRepo(REPO);

    const res = await fetch(`${gh.url}/repos/${REPO}`, { headers: { authorization: `Bearer ${token}` } });

    expect(((await res.json()) as { html_url: string }).html_url).toBe(`http://localhost:3961/${REPO}`);
  });
});
