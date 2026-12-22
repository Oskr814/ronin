import { describe, expect, it, vi } from 'vitest';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const crashedServices = vi.fn(async (): Promise<object[]> => []);
vi.mock('@domains/runtime/app.js', () => ({ crashedServices, maskVars: (text: string) => text, serviceLogs: async () => 'api-1 | Killed' }));
const checkInBrowser = vi.fn();
vi.mock('@domains/runtime/browser-check.js', () => ({ checkInBrowser }));
vi.mock('@domains/runtime/manifest.js', () => ({ publicUrl: () => 'http://preview.localhost:20000' }));
vi.mock('../preview/data.js', () => ({ describeServices: () => '- api:5000 → http://127.0.0.1:35577' }));

const { checkPreview, problemOf } = await import('../preview/check.js');

const clean = { unreachable: [], failed: [], serverErrors: [], pageErrors: [] };
const LOCAL = 'POST http://localhost:5001/api/login';
const session = { dir: '/w', app: { users: [{ role: 'admin' }] }, ctx: { publicPorts: { 36295: 20000 } } } as never;

describe('problemOf', () => {
  it('says nothing when all is well', () => {
    expect(problemOf(clean, [], 'admin')).toBeNull();
  });

  it("gives the manifest's repair what may be the manifest's", () => {
    const address = problemOf({ ...clean, unreachable: [LOCAL] }, [], 'admin');
    const login = problemOf({ ...clean, login: 'POST http://x/login: respondió 401' }, [], 'admin');

    expect(address).toEqual({ lines: [expect.stringContaining(LOCAL)], repairable: true });
    expect(login).toEqual({ lines: ['El login de `admin` no funcionó: POST http://x/login: respondió 401.'], repairable: true });
  });

  it("only tells an error of the app's code, and a lack of memory with what comes from it", () => {
    const oom = { service: 'api', exitCode: 1, oom: true };

    const code = problemOf({ ...clean, serverErrors: ['GET http://x/orders (500)'] }, [], 'admin');
    const memory = problemOf({ ...clean, login: 'no respondió' }, [oom], 'admin');
    const both = problemOf({ ...clean, unreachable: [LOCAL] }, [oom], 'admin');

    expect(code?.repairable).toBe(false);
    expect(memory).toEqual({ lines: [expect.any(String), 'El servicio `api` se cayó por falta de memoria.'], repairable: false });
    expect(both?.repairable).toBe(true);
  });
});

describe('checkPreview', () => {
  it('hands the agent what it found, the ports and the logs of what went down', async () => {
    checkInBrowser.mockResolvedValueOnce({ ...clean, unreachable: [LOCAL], pageErrors: ['TypeError: x'] });
    crashedServices.mockResolvedValueOnce([{ service: 'api', exitCode: 1, oom: false }]);

    const problem = await checkPreview(7, session, 'http://preview.localhost:20000', {});

    for (const part of [LOCAL, 'TypeError: x', 'api:5000 → http://127.0.0.1:35577', 'http://preview.localhost:20000 → http://127.0.0.1:36295', 'Killed'])
      expect(problem?.evidence).toContain(part);
  });

  it('never holds a preview because the check itself failed', async () => {
    checkInBrowser.mockRejectedValueOnce(new Error('no hay navegador'));

    const problem = await checkPreview(7, session, 'http://preview.localhost:20000', {});

    expect(problem).toBeNull();
  });
});
