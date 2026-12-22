import { describe, expect, it, vi } from 'vitest';

vi.mock('@platform/host/host.js', () => ({ host: vi.fn() }));
vi.mock('@platform/config/config.js', () => ({ config: {} }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: vi.fn() }));

const { onlyHere, resolverRules, Watcher } = await import('../browser-check.js');

const WEB = 'http://preview.localhost:20000';
const API = 'http://preview.localhost:20001';
const request = (method: string, url: string, over: { type?: string; error?: string } = {}) =>
  ({ method: () => method, url: () => url, resourceType: () => over.type ?? 'fetch', failure: () => (over.error ? { errorText: over.error } : null) }) as never;
const response = (method: string, url: string, status: number, type?: string) =>
  ({ status: () => status, request: () => request(method, url, type ? { type } : {}) }) as never;
const watcher = () => new Watcher(new Set([WEB, API]));

describe('resolverRules', () => {
  it("leads the app's public addresses to its ports, before closing this machine", () => {
    const rules = resolverRules([{ from: 'preview.localhost:20000', to: 36295 }]).split(', ');

    expect(rules[0]).toBe('MAP preview.localhost:20000 127.0.0.1:36295');
    expect(rules.slice(1)).toEqual(expect.arrayContaining(['MAP localhost ~NOTFOUND', 'MAP *.localhost ~NOTFOUND', 'MAP 127.* ~NOTFOUND']));
  });
});

describe('onlyHere', () => {
  it('tells the names only this machine or its containers resolve', () => {
    const here = ['localhost', '127.0.0.1', '[::1]', '0.0.0.0', 'api', 'x.localhost'].map(onlyHere);
    const anywhere = ['cdn.example.com', '93.184.216.34'].map(onlyHere);

    expect(here).toEqual([true, true, true, true, true, true]);
    expect(anywhere).toEqual([false, false]);
  });
});

describe('Watcher', () => {
  it("finds a login that calls the port of a developer's machine, without its query", () => {
    const w = watcher();

    w.submitted();
    w.request(request('POST', 'http://localhost:5001/api/login?token=abc'));

    expect(w.findings.unreachable).toEqual(['POST http://localhost:5001/api/login']);
    expect(w.answered).toBe(true);
  });

  it('takes the first call after the form that is not a GET as the login', () => {
    const rejected = watcher();
    const accepted = watcher();

    rejected.submitted();
    rejected.response(response('GET', `${API}/flags`, 401));
    rejected.response(response('POST', `${API}/login`, 401));
    accepted.submitted();
    accepted.response(response('POST', `${API}/login`, 200));
    accepted.response(response('POST', `${API}/events`, 422));

    expect(rejected.findings.login).toBe(`POST ${API}/login: respondió 401`);
    expect(accepted.findings.login).toBeUndefined();
  });

  it('tells a part of the page that fails from a call the app answers with an error', () => {
    const w = watcher();

    w.response(response('GET', `${WEB}/src/main.tsx`, 500, 'script'));
    w.response(response('GET', `${API}/orders`, 500));
    w.failure(request('GET', `${API}/users`, { error: 'net::ERR_CONNECTION_REFUSED' }));

    expect(w.findings.failed).toEqual([`GET ${WEB}/src/main.tsx (500)`, `GET ${API}/users (net::ERR_CONNECTION_REFUSED)`]);
    expect(w.findings.serverErrors).toEqual([`GET ${API}/orders (500)`]);
  });

  it('leaves out other sites, what the page cancels, and a 4xx outside the login', () => {
    const w = watcher();

    w.failure(request('GET', 'https://cdn.example.com/font.woff2', { error: 'net::ERR_FAILED' }));
    w.failure(request('GET', `${API}/me`, { error: 'net::ERR_ABORTED' }));
    w.response(response('GET', `${API}/me`, 401));

    expect(w.findings).toEqual({ unreachable: [], failed: [], serverErrors: [], pageErrors: [] });
  });
});
