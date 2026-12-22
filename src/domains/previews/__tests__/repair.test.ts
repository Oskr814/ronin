import { describe, expect, it, vi } from 'vitest';

// ronin repairs how the app comes up (#925): the agent's manifest is checked
// before anything runs, a failed step is handed to it at most MAX_REPAIRS
// times, and what brought the app up is saved with its reason. Invented data.
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: vi.fn() }));
vi.mock('@platform/agents/workshop.js', () => ({ refreshWorkshop: vi.fn() }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('../preview/data.js', () => ({ withOutputDir: vi.fn() }));

const { AppUpFailure, MAX_REPAIRS, ManifestRepairFailed, readAgentOutput, upWithRepair, validateAgentManifest } = await import('../preview/repair.js');

const manifest = (run: string, name = 'dashboard') =>
  JSON.stringify({
    apps: {
      [name]: {
        path: `apps/${name}`,
        compose: { files: ['docker-compose.yml'] },
        steps: [{ compose: 'up' }, { run, name: 'build' }, { start: 'pnpm dev --port {{port.web}}', name: 'web' }],
        baseUrl: 'http://127.0.0.1:{{port.web}}',
        users: [{ role: 'admin', username: 'admin@example.com', password: 'seed-admin' }],
        login: [{ goto: '/login' }],
      },
    },
  });
const BROKEN = manifest('pnpm turbo run build --filter=dashboard');
const FIXED = manifest("pnpm --filter '{./apps/dashboard}^...' --if-present run build");
const stepFailed = (message = '"pnpm turbo run build" salió con código 126\nExec format error') =>
  new AppUpFailure(new Error(message), 'dashboard', '==> up.log <==\nExec format error');

describe('validateAgentManifest', () => {
  it('takes a manifest that still has the app, and whose stack steps are only `{{compose}} exec`', () => {
    const text = manifest('{{compose}} exec -T api pnpm db:migrate');

    const parsed = validateAgentManifest(text, { appName: 'dashboard', confined: true });

    expect(Object.keys(parsed.apps)).toEqual(['dashboard']);
  });

  it('refuses one without the app, or one that asks the stack for more in an agent checkout', () => {
    const otherApp = () => validateAgentManifest(manifest('pnpm build', 'web'), { appName: 'dashboard', confined: true });
    const shell = () => validateAgentManifest(manifest('{{compose}} exec api pnpm migrate && pnpm seed'), { confined: true });
    const run = () => validateAgentManifest(manifest('{{compose}} run api pnpm migrate'), { confined: true });

    expect(otherApp).toThrow(/ya no define la aplicación "dashboard"/);
    expect(shell).toThrow(/no lleva nada de sh/);
    expect(run).toThrow(/solo corre `\{\{compose\}\} exec`/);
    expect(validateAgentManifest(manifest('{{compose}} run api pnpm migrate'), { confined: false }).apps.dashboard).toBeTruthy();
  });
});

describe('readAgentOutput', () => {
  const request = { current: BROKEN, appName: 'dashboard', tried: [] };

  it('takes the manifest and the first line of its reason', () => {
    const out = readAgentOutput(FIXED, 'Construye con pnpm --filter\nmás detalle', request, true);

    expect(out).toEqual({ text: `${FIXED}\n`, reason: 'Construye con pnpm --filter' });
  });

  it('refuses no manifest, no reason, bad JSON, or the same manifest', () => {
    expect(() => readAgentOutput(null, 'x', request, true)).toThrow(/no dejó un ronin.app.json/);
    expect(() => readAgentOutput(FIXED, '  ', request, true)).toThrow(/no dijo qué cambió/);
    expect(() => readAgentOutput('{', 'x', request, true)).toThrow(/no es JSON válido/);
    expect(() => readAgentOutput(JSON.stringify(JSON.parse(BROKEN), null, 2), 'x', request, true)).toThrow(/dejó el manifiesto igual/);
  });
});

describe('upWithRepair', () => {
  it('brings the app up with the manifest it has, asking nothing', async () => {
    const up = vi.fn(async (m: string) => `arriba con ${m.length}`);
    const ask = vi.fn();
    const save = vi.fn();

    const out = await upWithRepair({ prNumber: 7, manifest: FIXED, up, ask, save });

    expect(out).toEqual({ value: `arriba con ${FIXED.length}`, manifest: FIXED });
    expect(ask).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('hands a failed step to the agent, tries again with its manifest, and saves it with its reason', async () => {
    const up = vi.fn(async (m: string) => {
      if (m === BROKEN) throw stepFailed();
      return 'arriba';
    });
    const ask = vi.fn(async () => ({ text: FIXED, reason: 'Construye con pnpm --filter en vez de turbo' }));
    const save = vi.fn(async () => {});

    const out = await upWithRepair({ prNumber: 7, manifest: BROKEN, up, ask, save });

    expect(out).toEqual({ value: 'arriba', manifest: FIXED, learned: 'Construye con pnpm --filter en vez de turbo' });
    expect(ask).toHaveBeenCalledWith({
      current: BROKEN,
      appName: 'dashboard',
      failure: { error: expect.stringContaining('Exec format error'), logs: expect.stringContaining('up.log') },
      tried: [],
    });
    expect(save).toHaveBeenCalledWith(FIXED, 'Construye con pnpm --filter en vez de turbo');
  });

  it(`gives up after ${MAX_REPAIRS} repairs, with the original error and what was tried`, async () => {
    let n = 0;
    const up = vi.fn(async () => {
      throw stepFailed(n++ === 0 ? 'falló el build' : `falló otra vez (${n})`);
    });
    const ask = vi.fn(async ({ tried }: { tried: string[] }) => ({ text: manifest(`pnpm build:${tried.length}`), reason: `intento ${tried.length + 1}` }));
    const save = vi.fn();

    const failed = await upWithRepair({ prNumber: 7, manifest: BROKEN, up, ask, save }).catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(ManifestRepairFailed);
    expect((failed as Error).message).toBe('falló el build');
    expect((failed as InstanceType<typeof ManifestRepairFailed>).tried).toEqual([
      'intento 1 → siguió fallando: falló otra vez (2)',
      'intento 2 → siguió fallando: falló otra vez (3)',
    ]);
    expect(up).toHaveBeenCalledTimes(MAX_REPAIRS + 1);
    expect(save).not.toHaveBeenCalled();
  });

  it('lets through a failure that is not a step, and one of a stopped preview, untouched', async () => {
    const notAStep = new Error('hay varias aplicaciones');
    const ask = vi.fn();

    const other = upWithRepair({ prNumber: 7, manifest: BROKEN, up: async () => Promise.reject(notAStep), ask });
    const stopped = upWithRepair({ prNumber: 7, manifest: BROKEN, up: async () => Promise.reject(stepFailed('cortado')), ask, stopped: async () => true });

    await expect(other).rejects.toBe(notAStep);
    await expect(stopped).rejects.toThrow('cortado');
    expect(ask).not.toHaveBeenCalled();
  });

  it('says what the agent could not do when its repair fails', async () => {
    const ask = vi.fn(async () => Promise.reject(new Error('el agente dejó el manifiesto igual')));

    const failed = await upWithRepair({ prNumber: 7, manifest: BROKEN, up: async () => Promise.reject(stepFailed('falló el build')), ask }).catch(
      (error: unknown) => error,
    );

    expect((failed as Error).message).toBe('falló el build');
    expect((failed as InstanceType<typeof ManifestRepairFailed>).tried).toEqual(['No se pudo ajustar: el agente dejó el manifiesto igual']);
  });

  it('has the agent write the first one when there is none, and saves it once the app is up', async () => {
    const ask = vi.fn(async () => ({ text: FIXED, reason: 'Escrito desde el compose y los scripts de apps/dashboard' }));
    const save = vi.fn(async () => {});

    const out = await upWithRepair({ prNumber: 7, manifest: null, up: async () => 'arriba', ask, save });

    expect(ask).toHaveBeenCalledWith({ current: null, tried: [] });
    expect(out.learned).toBe('Escrito desde el compose y los scripts de apps/dashboard');
    expect(save).toHaveBeenCalledWith(FIXED, 'Escrito desde el compose y los scripts de apps/dashboard');
  });

  it('fails with the missing manifest when the agent cannot write one', async () => {
    const missing = new Error('no sé cómo levantar la aplicación');
    const ask = vi.fn(async () => Promise.reject(new Error('el agente no dejó un ronin.app.json')));
    const up = vi.fn();

    const failed = await upWithRepair({ prNumber: 7, manifest: null, missing, up, ask }).catch((error: unknown) => error);

    expect((failed as Error).message).toBe('no sé cómo levantar la aplicación');
    expect((failed as InstanceType<typeof ManifestRepairFailed>).tried).toEqual(['Escribir uno desde el repositorio: el agente no dejó un ronin.app.json']);
    expect(up).not.toHaveBeenCalled();
  });
});

describe('upWithRepair with a check', () => {
  const wrong = (repairable = true) => ({ lines: ['La página llama a `localhost:5001`.'], repairable, evidence: 'evidencia' });
  const up = async (m: string) => m;

  it('hands the agent what the check found, with the app up, and saves the manifest that passes it', async () => {
    const ask = vi.fn(async () => ({ text: FIXED, reason: 'La URL de la API es la pública' }));
    const save = vi.fn(async () => {});

    const out = await upWithRepair({ prNumber: 7, manifest: BROKEN, up, check: async (m) => (m === BROKEN ? wrong() : null), ask, save });

    expect(ask).toHaveBeenCalledWith({ current: BROKEN, running: true, failure: { error: 'evidencia', logs: '' }, tried: [] });
    expect(out).toEqual({ value: FIXED, manifest: FIXED, learned: 'La URL de la API es la pública' });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("hands it over as it is when the agent says it isn't the manifest's, or no manifest could fix it", async () => {
    const bringUp = vi.fn(up);
    const ask = vi.fn(async () => ({ diagnosis: 'El login falla por un cambio del código' }));

    const told = await upWithRepair({ prNumber: 7, manifest: BROKEN, up: bringUp, check: async () => wrong(), ask });
    const memory = await upWithRepair({ prNumber: 7, manifest: BROKEN, up: bringUp, check: async () => wrong(false), ask });

    expect(told).toEqual({ value: BROKEN, manifest: BROKEN, problem: { problems: wrong().lines, diagnosis: 'El login falla por un cambio del código' } });
    expect(memory).toEqual({ value: BROKEN, manifest: BROKEN, problem: { problems: wrong().lines } });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(bringUp).toHaveBeenCalledTimes(2);
  });

  it('goes back to the manifest that came up when no repair works, saving none', async () => {
    const bringUp = vi.fn(async (m: string) => {
      if (m === FIXED) throw stepFailed('falló el build');
      return m;
    });
    const ask = vi.fn(async ({ tried }: { tried: string[] }) => (tried.length ? { text: manifest('pnpm x'), reason: 'otro' } : { text: FIXED, reason: 'uno' }));
    const save = vi.fn();

    const out = await upWithRepair({ prNumber: 7, manifest: BROKEN, up: bringUp, check: async () => wrong(), ask, save });

    expect(bringUp.mock.calls.map(([m]) => m)).toEqual([BROKEN, FIXED, manifest('pnpm x'), BROKEN]);
    expect(out).toMatchObject({ value: BROKEN, manifest: BROKEN });
    expect(out.problem?.tried).toEqual(['uno → siguió fallando: falló el build', 'otro → siguió fallando: La página llama a `localhost:5001`.']);
    expect(save).not.toHaveBeenCalled();
  });

  it('says what was wrong and what was tried when the first manifest no longer comes up', async () => {
    let ups = 0;
    const bringUp = async (m: string) => (++ups === 3 || m === FIXED ? Promise.reject(stepFailed('falló el build')) : m);
    const ask = vi.fn(async ({ tried }: { tried: string[] }) => (tried.length ? Promise.reject(new Error('sin respuesta')) : { text: FIXED, reason: 'uno' }));

    const failed = await upWithRepair({ prNumber: 7, manifest: BROKEN, up: bringUp, check: async () => wrong(), ask }).catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(ManifestRepairFailed);
    expect((failed as InstanceType<typeof ManifestRepairFailed>).tried).toEqual([
      ...wrong().lines,
      'uno → siguió fallando: falló el build',
      'No se pudo ajustar: sin respuesta',
    ]);
  });

  it('keeps the repair of a step whose app then fails its check for something else', async () => {
    const bringUp = async (m: string) => (m === BROKEN ? Promise.reject(stepFailed()) : m);
    const save = vi.fn(async () => {});

    const out = await upWithRepair({
      prNumber: 7,
      manifest: BROKEN,
      up: bringUp,
      check: async () => wrong(false),
      ask: async () => ({ text: FIXED, reason: 'con pnpm' }),
      save,
    });

    expect(out).toEqual({ value: FIXED, manifest: FIXED, learned: 'con pnpm', problem: { problems: wrong().lines } });
    expect(save).toHaveBeenCalledWith(FIXED, 'con pnpm');
  });
});
