import { beforeEach, describe, expect, it, vi } from 'vitest';

const exec = vi.fn();
let composed: object = {};
vi.mock('@platform/host/host.js', () => ({
  host: () => ({ exec: (...args: unknown[]) => exec(...args), fs: { readFile: async () => JSON.stringify(composed) } }),
}));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
const state = { current: { project: 'ronin-app-web-pr-7', composeFile: '/s/compose.json' } as object | null };
vi.mock('../app/state.js', async (importOriginal) => ({ ...(await importOriginal<object>()), readState: async () => state.current }));

const { crashedServices, parseComposePs, restartCode, serviceLogs } = await import('../app/health.js');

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

describe('restartCode (#1447)', () => {
  const bind = (source: string) => ({ type: 'bind', source, target: '/x' });
  const restartedBy = () => exec.mock.calls.map(([, args]) => args as string[]).find((args) => args.includes('restart'));

  beforeEach(() => {
    composed = {
      services: {
        db: { volumes: [{ type: 'volume', source: 'datos' }, bind('/w/db/init.sql')] },
        api: { volumes: [bind('/w/api')] },
        jobs: { volumes: [bind('/w/jobs')] },
        migrate: { volumes: [bind('/w/api')] },
        cache: {},
      },
    };
    exec.mockResolvedValue({ stdout: lines(service('db', 'running'), service('api', 'running'), service('jobs', 'running'), service('cache', 'running')) });
  });

  it('restarts only the running services that mount what changed', async () => {
    const names = await restartCode('/w', ['api/models/order.py', 'README.md']);

    expect(names).toEqual(['api']);
    expect(restartedBy()?.slice(-2)).toEqual(['restart', 'api']);
  });

  it('restarts all that mount the checkout when no change is in one of them', async () => {
    const names = await restartCode('/w', []);

    expect(names).toEqual(['db', 'api', 'jobs']);
  });

  it('does nothing without a compose', async () => {
    state.current = { project: 'x' };

    const names = await restartCode('/w', ['api/a.py']);

    expect(names).toEqual([]);
    expect(exec).not.toHaveBeenCalled();
  });
});
