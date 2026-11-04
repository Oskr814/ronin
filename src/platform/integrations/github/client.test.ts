import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RateLimitReading } from '@platform/github/rate-limit-headers.js';
import { expectIntegrationError } from '../contract-tests/common.js';
import { GithubClient, nextPageOf, operationOf, rateLimitResetOf } from './client.js';
import { startGithubSimulator, type RunningSimulator } from './simulator/server.js';

// The client against the simulated GitHub: what each answer becomes.

const REPO = 'northwind/shoppingcart';

let gh: RunningSimulator;
let client: GithubClient;
let readings: RateLimitReading[];

function clientFor(token: string, opts: { timeoutMs?: number; onRateLimit?: (r: RateLimitReading) => void } = {}): GithubClient {
  return new GithubClient({ token, baseUrl: gh.url, now: () => gh.sim.clock.now(), ...opts });
}

beforeEach(async () => {
  gh = await startGithubSimulator();
  const { token } = gh.sim.addUser('ana');
  gh.sim.addRepo(REPO);
  readings = [];
  client = clientFor(token, { onRateLimit: (r) => void readings.push(r) });
});

afterEach(async () => {
  await gh.stop();
});

const openPull = async (branch = 'feature/export') => {
  gh.sim.push(REPO, branch);

  const { data } = await client.rest<{ number: number; head: { sha: string } }>('POST', `/repos/${REPO}/pulls`, {
    title: 'Exportar',
    head: branch,
    base: 'main',
  });

  return data;
};

describe('GithubClient.rest', () => {
  it('devuelve el JSON, el status y los headers', async () => {
    const response = await client.rest<{ login: string }>('GET', '/user');

    expect(response.status).toBe(200);
    expect(response.data.login).toBe('ana');
    expect(response.headers.get('x-ratelimit-resource')).toBe('core');
  });

  it('404 es not_found, con el status y la ruta en el mensaje', async () => {
    const error = await expectIntegrationError(client.rest('GET', `/repos/${REPO}/issues/999`), 'not_found');

    expect(error.message).toContain(`GET /repos/${REPO}/issues/999`);
    expect(error.message).toContain('HTTP 404');
    expect(error.retryable).toBe(false);
  });

  it('409 es conflict: el head se movió', async () => {
    const pull = await openPull();
    gh.sim.push(REPO, 'feature/export');

    const merging = client.rest('PUT', `/repos/${REPO}/pulls/${pull.number}/merge`, { sha: pull.head.sha });

    const error = await expectIntegrationError(merging, 'conflict');
    expect(error.message).toContain('Head branch was modified');
  });

  it('405 es conflict: no se puede mergear', async () => {
    gh.sim.push(REPO, 'feature/draft');
    const { data } = await client.rest<{ number: number }>('POST', `/repos/${REPO}/pulls`, {
      title: 'Borrador',
      head: 'feature/draft',
      base: 'main',
      draft: true,
    });

    const merging = client.rest('PUT', `/repos/${REPO}/pulls/${data.number}/merge`, {});

    const error = await expectIntegrationError(merging, 'conflict');
    expect(error.message).toContain('HTTP 405');
  });

  it('422 es invalid, con lo que falló', async () => {
    const opening = client.rest('POST', `/repos/${REPO}/pulls`, { title: 'Nada', head: 'feature/no-existe', base: 'main' });

    const error = await expectIntegrationError(opening, 'invalid');
    expect(error.message).toContain('Validation Failed');
    expect(error.message).toContain('head');
  });

  it('el 422 de «ya existe» es conflict', async () => {
    await openPull();

    const again = client.rest('POST', `/repos/${REPO}/pulls`, { title: 'Otra vez', head: 'feature/export', base: 'main' });

    const error = await expectIntegrationError(again, 'conflict');
    expect(error.message).toContain('A pull request already exists');
  });

  it('401 es unauthorized', async () => {
    const stranger = clientFor('ghp_no_existe');

    await expectIntegrationError(stranger.rest('GET', '/user'), 'unauthorized');
  });

  it('403 sin límite es forbidden', async () => {
    const { token } = gh.sim.addUser('beto', { permission: 'read' });
    const issue = gh.sim.createIssue(REPO, { title: 'Algo', by: 'ana' });

    const commenting = clientFor(token).rest('POST', `/repos/${REPO}/issues/${issue.number}/comments`, { body: 'Hola' });

    const error = await expectIntegrationError(commenting, 'forbidden');
    expect(error.retryable).toBe(false);
  });

  it('el límite primario es rate_limited con el reset de x-ratelimit-reset, y después vuelve', async () => {
    const resetAt = gh.sim.rateLimitNext();

    const error = await expectIntegrationError(client.rest('GET', '/user'), 'rate_limited');

    expect(error.resetAt?.getTime()).toBe(resetAt.getTime());
    expect(error.retryable).toBe(true);
    expect((await client.rest('GET', '/user')).status).toBe(200);
  });

  it('agotar las llamadas de la hora es rate_limited hasta el fin de la ventana', async () => {
    await gh.stop();
    gh = await startGithubSimulator({ rateLimit: 2 });
    const { token } = gh.sim.addUser('ana');
    const limited = clientFor(token);
    const windowEnds = Math.floor(gh.sim.now().getTime() / 1000) + 3600;
    await limited.rest('GET', '/user');
    await limited.rest('GET', '/user');

    const error = await expectIntegrationError(limited.rest('GET', '/user'), 'rate_limited');

    expect(error.resetAt?.getTime()).toBe(windowEnds * 1000);
  });

  it('el límite secundario con Retry-After resetea en ese plazo', async () => {
    gh.sim.failNext({ kind: 'secondary_rate_limit', retryAfter: 120 });

    const error = await expectIntegrationError(client.rest('GET', '/user'), 'rate_limited');

    expect(error.resetAt?.getTime()).toBe(gh.sim.clock.now().getTime() + 120_000);
  });

  it('el límite secundario sin Retry-After espera un minuto', async () => {
    gh.sim.failNext({ kind: 'secondary_rate_limit' });

    const error = await expectIntegrationError(client.rest('GET', '/user'), 'rate_limited');

    expect(error.message).toContain('secondary rate limit');
    expect(error.resetAt?.getTime()).toBe(gh.sim.clock.now().getTime() + 60_000);
  });

  it('un 429 es rate_limited', async () => {
    gh.sim.failNext({ kind: 'status', status: 429, message: 'Too Many Requests' });

    await expectIntegrationError(client.rest('GET', '/user'), 'rate_limited');
  });

  it.each([500, 502, 503])('%i es transient', async (status) => {
    gh.sim.failNext({ kind: 'status', status });

    const error = await expectIntegrationError(client.rest('GET', '/user'), 'transient');

    expect(error.retryable).toBe(true);
  });

  it('una conexión cortada es transient', async () => {
    gh.sim.failNext({ kind: 'drop' });

    await expectIntegrationError(client.rest('GET', '/user'), 'transient');
  });

  it('un servidor que no está es transient', async () => {
    const url = gh.url;
    await gh.stop();
    const nowhere = new GithubClient({ token: 'x', baseUrl: url });

    await expectIntegrationError(nowhere.rest('GET', '/user'), 'transient');

    gh = await startGithubSimulator();
  });

  it('una respuesta que no llega es transient, por timeout', async () => {
    const { token } = gh.sim.addUser('carla');
    gh.sim.failNext({ kind: 'hang' });

    const error = await expectIntegrationError(clientFor(token, { timeoutMs: 200 }).rest('GET', '/user'), 'transient');

    expect(error.message).toContain('timeout');
  });

  it('no manda el token a una URL fuera de su base', async () => {
    const error = await expectIntegrationError(client.rest('GET', 'https://example.com/repos'), 'invalid');

    expect(error.message).toContain('fuera de');
    expect(gh.sim.requests).toEqual([]);
  });

  it('avisa el límite de cada respuesta, y un aviso que falla no cambia el resultado', async () => {
    const { token } = gh.sim.addUser('carla');
    const failing = clientFor(token, {
      onRateLimit: () => {
        throw new Error('el registro no anda');
      },
    });

    await client.rest('GET', '/user');

    expect(readings).toEqual([expect.objectContaining({ exhausted: false, remaining: 4999, limit: 5000 })]);
    expect((await failing.rest('GET', '/user')).status).toBe(200);
  });
});

describe('GithubClient.paginate', () => {
  it('sigue el Link hasta la última página', async () => {
    for (let i = 1; i <= 5; i++) gh.sim.createIssue(REPO, { title: `Issue ${i}`, by: 'ana' });

    const issues = await client.paginate<{ number: number }>(`/repos/${REPO}/issues?per_page=2&direction=asc`);

    expect(issues.map((i) => i.number)).toEqual([1, 2, 3, 4, 5]);
    expect(gh.sim.requests).toHaveLength(3);
  });

  it('pide de a 100 si la ruta no dice', async () => {
    await client.paginate(`/repos/${REPO}/issues`);

    expect(gh.sim.requests[0]!.path).toBe(`/repos/${REPO}/issues?per_page=100`);
  });
});

describe('GithubClient.graphql', () => {
  it('devuelve data', async () => {
    const data = await client.graphql<{ viewer: { login: string } }>('query Viewer { viewer { login } }');

    expect(data.viewer.login).toBe('ana');
  });

  it('RATE_LIMITED con un 200 es rate_limited, con el reset de los headers', async () => {
    const resetAt = gh.sim.rateLimitNext();

    const error = await expectIntegrationError(client.graphql('query Viewer { viewer { login } }'), 'rate_limited');

    expect(error.resetAt?.getTime()).toBe(resetAt.getTime());
    expect(readings.at(-1)).toMatchObject({ exhausted: true, resetAt: resetAt.toISOString() });
  });

  it('NOT_FOUND es not_found', async () => {
    const reading = client.graphql('query Issue($owner: String!, $name: String!, $number: Int!) { x }', { owner: 'northwind', name: 'nada', number: 1 });

    const error = await expectIntegrationError(reading, 'not_found');
    expect(error.message).toContain('Could not resolve to a Repository');
  });

  it('FORBIDDEN es forbidden', async () => {
    const pull = await openPull();
    const { data } = await client.rest<{ node_id: string }>('GET', `/repos/${REPO}/pulls/${pull.number}`);
    const { token } = gh.sim.addUser('beto', { permission: 'read' });

    const converting = clientFor(token).graphql('mutation ConvertPullRequestToDraft($pullRequestId: ID!) { x }', { pullRequestId: data.node_id });

    await expectIntegrationError(converting, 'forbidden');
  });

  it('otro error es invalid, con su mensaje', async () => {
    const pull = await openPull();
    const { data } = await client.rest<{ node_id: string }>('GET', `/repos/${REPO}/pulls/${pull.number}`);

    const enabling = client.graphql('mutation EnablePullRequestAutoMerge($pullRequestId: ID!) { x }', { pullRequestId: data.node_id });

    const error = await expectIntegrationError(enabling, 'invalid');
    expect(error.message).toContain('Pull request is in clean status');
  });

  it('un error HTTP se traduce como en REST', async () => {
    gh.sim.failNext({ kind: 'status', status: 502 });

    await expectIntegrationError(client.graphql('query Viewer { viewer { login } }'), 'transient');
  });
});

describe('rateLimitResetOf', () => {
  const now = new Date('2026-01-05T12:00:00Z');

  it('sin reset conocido, el primario espera 15 minutos', () => {
    const headers = new Headers({ 'x-ratelimit-remaining': '0' });

    const resetAt = rateLimitResetOf(403, headers, '', now);

    expect(resetAt?.getTime()).toBe(now.getTime() + 15 * 60_000);
  });

  it('reconoce el primario por sus palabras', () => {
    const resetAt = rateLimitResetOf(403, new Headers(), 'API rate limit exceeded for user ID 1.', now);

    expect(resetAt).not.toBeNull();
  });

  it('un 403 con llamadas de sobra no es un límite', () => {
    const headers = new Headers({ 'x-ratelimit-remaining': '4000' });

    expect(rateLimitResetOf(403, headers, 'Resource not accessible by personal access token', now)).toBeNull();
  });
});

describe('ayudantes', () => {
  it('nextPageOf lee el next del Link', () => {
    const link = '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=5>; rel="last"';

    expect(nextPageOf(link)).toBe('https://api.github.com/x?page=2');
    expect(nextPageOf('<https://api.github.com/x?page=1>; rel="prev"')).toBeNull();
    expect(nextPageOf(null)).toBeNull();
  });

  it('operationOf lee el nombre de la operación', () => {
    expect(operationOf('mutation EnablePullRequestAutoMerge($id: ID!) { x }')).toBe('EnablePullRequestAutoMerge');
    expect(operationOf('{ viewer { login } }')).toBe('anonymous');
  });
});
