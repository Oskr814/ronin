import { beforeEach, describe, expect, it, vi } from 'vitest';

const exec = vi.fn();
vi.mock('@platform/host/host.js', () => ({ host: () => ({ exec: (...args: unknown[]) => exec(...args) }) }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
const state = { current: { project: 'ronin-app-web-pr-7', composeFile: '/s/compose.json' } as object | null };
vi.mock('../app/state.js', async (importOriginal) => ({ ...(await importOriginal<object>()), readState: async () => state.current }));

const { crashedServices, parseComposePs, serviceLogs } = await import('../app/health.js');

const service = (Service: string, State: string, ExitCode = 0) => ({ ID: `id-${Service}`, Service, State, ExitCode });
const lines = (...all: object[]) => all.map((s) => JSON.stringify(s)).join('\n');

beforeEach(() => {
  exec.mockReset();
  state.current = { project: 'ronin-app-web-pr-7', composeFile: '/s/compose.json' };
});

describe('parseComposePs', () => {
  it('reads one object per line, an array, and nothing', () => {
    const api = service('api', 'running');

    const read = [`${lines(api)}\n`, JSON.stringify([api]), ''].map(parseComposePs);

    expect(read).toEqual([[api], [api], []]);
  });
});

describe('crashedServices', () => {
  it('names the ones that went down, and which for lack of memory, not a job that ended well', async () => {
    exec.mockResolvedValueOnce({
      stdout: lines(service('db', 'running'), service('init', 'exited'), service('api', 'exited', 1), service('jobs', 'restarting', 2)),
    });
    exec.mockResolvedValueOnce({ stdout: 'id-api true\nid-jobs false\n' });

    const down = await crashedServices('/w');

    expect(down).toEqual([
      { service: 'api', exitCode: 1, oom: true },
      { service: 'jobs', exitCode: 2, oom: false },
    ]);
  });

  it('asks nothing else when all are up, or the app has no compose', async () => {
    exec.mockResolvedValueOnce({ stdout: lines(service('db', 'running')) });

    const up = await crashedServices('/w');
    state.current = { project: 'x' };
    const none = await crashedServices('/w');

    expect([up, none]).toEqual([[], []]);
    expect(exec).toHaveBeenCalledTimes(1);
  });
});

describe('serviceLogs', () => {
  it('hides the values of the variables', async () => {
    exec.mockResolvedValue({ stdout: 'api-1 | clave: valor-de-prueba' });

    const logs = await serviceLogs('/w', ['api'], { API_KEY: 'valor-de-prueba' });

    expect(logs).toBe('api-1 | clave: [API_KEY oculto]');
  });
});
