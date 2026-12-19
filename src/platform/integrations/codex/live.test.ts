import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTestDb } from '@platform/db/use-test-db.js';

useTestDb(['quotas']);

const { allowedCommand, commandDecision, commandEndStep, commandStep, innerCommand, LiveCodex, patchPaths, toolStep } = await import('./live.js');
const { quotaFor } = await import('@platform/quotas/quotas.js');
const { codexQuotaKey } = await import('./quota.js');
const { codexCallsIn, codexRpcIn, installFakeCodex, scriptCodex } = await import('./simulator/fake-codex.js');

const command = installFakeCodex();
let cwd: string;
let accountHome: string;

beforeEach(() => {
  process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-live-codex-logs-'));
  cwd = mkdtempSync(join(tmpdir(), 'ronin-live-codex-'));
  accountHome = mkdtempSync(join(tmpdir(), 'ronin-live-codex-account-'));
  writeFileSync(join(accountHome, 'auth.json'), '{}');
});

function live(opts: Partial<ConstructorParameters<typeof LiveCodex>[0]> = {}) {
  return new LiveCodex({ command, account: 'equipo', codexHome: accountHome, cwd, user: null, pluginDir: '/nope', label: 'prueba', access: 'read', ...opts });
}

const said = (text: string) => ({ method: 'item/completed', params: { item: { id: 'm1', type: 'agentMessage', text } } });
const patch = (paths: string[], status = 'completed') => ({
  started: {
    method: 'item/started',
    params: { item: { id: 'p1', type: 'fileChange', changes: paths.map((path) => ({ path, kind: 'update', diff: '' })), status: 'inProgress' } },
  },
  completed: {
    method: 'item/completed',
    params: { item: { id: 'p1', type: 'fileChange', changes: paths.map((path) => ({ path, kind: 'update', diff: '' })), status } },
  },
});

describe("Codex's live agent", () => {
  it('opens a thread in the checkout and answers each message as a turn, with its steps', async () => {
    // Arrange
    scriptCodex(cwd, {
      thread: 'thread-5',
      turns: [
        {
          notifications: [
            {
              method: 'item/started',
              params: {
                item: {
                  id: 'c1',
                  type: 'commandExecution',
                  command: 'cat src/a.ts',
                  commandActions: [{ type: 'read', path: `${cwd}/src/a.ts`, name: 'a.ts', command: 'cat src/a.ts' }],
                },
              },
            },
            said('Es un filtro.'),
          ],
        },
      ],
    });
    const agent = live({ textSteps: true });
    const steps: string[] = [];

    // Act
    await agent.start();
    const result = await agent.ask('¿Qué hace?', (s) => steps.push(s));
    await agent.stop();

    // Assert
    expect(result).toMatchObject({ ok: true, reply: 'Es un filtro.', interrupted: false });
    expect(agent.sessionId).toBe('thread-5');
    expect(steps).toEqual(['Leyó src/a.ts', 'Es un filtro.']);
    const start = codexRpcIn(cwd).find((m) => m.method === 'thread/start');
    expect(start?.params).toMatchObject({ cwd, approvalPolicy: 'untrusted', sandbox: 'danger-full-access' });
    expect(codexCallsIn(cwd)[0]!.env).toMatchObject({ RONIN_APP_PROCESS: '1' });
  });

  it('goes on with the session it resumes, or on a copy of it', async () => {
    // Arrange
    scriptCodex(cwd, { thread: 'thread-copia', turns: [] });

    // Act
    const resumed = live({ resume: 'thread-1' });
    await resumed.start();
    await resumed.stop();
    const forked = live({ resume: 'thread-1', fork: true });
    await forked.start();
    await forked.stop();

    // Assert
    const methods = codexRpcIn(cwd).map((m) => m.method);
    expect(methods).toContain('thread/resume');
    expect(methods).toContain('thread/fork');
    expect(resumed.sessionId).toBe('thread-1');
    expect(forked.sessionId).toBe('thread-copia');
  });

  it('with access to edit, accepts a patch inside its checkout and says each file it changed', async () => {
    // Arrange
    const p = patch([`${cwd}/src/app.css`]);
    // The patch starts before its approval: a first turn starts it, the second asks for it.
    scriptCodex(cwd, {
      turns: [
        {
          requests: [],
          notifications: [p.started],
        },
        {
          requests: [{ method: 'item/fileChange/requestApproval', params: { itemId: 'p1', threadId: 't', turnId: 't2' } }],
          notifications: [p.completed, said('Listo.')],
        },
      ],
    });
    const agent = live({ access: 'edit' });
    const edits: string[] = [];
    const steps: string[] = [];

    // Act
    await agent.start();
    await agent.ask('Mira', () => {});
    const result = await agent.ask(
      'Cambia el color',
      (s) => steps.push(s),
      (path) => edits.push(path),
    );
    await agent.stop();

    // Assert
    expect(result.reply).toBe('Listo.');
    expect(edits).toEqual(['src/app.css']);
    expect(steps).toContain('Editó src/app.css');
    expect(codexRpcIn(cwd).find((m) => m.method === undefined && m.result?.decision)?.result).toEqual({ decision: 'accept' });
  });

  it('declines every patch with access to read only', async () => {
    // Arrange
    const p = patch([`${cwd}/src/app.css`]);
    scriptCodex(cwd, {
      turns: [
        { requests: [], notifications: [p.started] },
        { requests: [{ method: 'item/fileChange/requestApproval', params: { itemId: 'p1' } }], notifications: [said('No pude.')] },
      ],
    });
    const agent = live({ access: 'read' });

    // Act
    await agent.start();
    await agent.ask('Mira', () => {});
    await agent.ask('Cambia', () => {});
    await agent.stop();

    // Assert
    expect(codexRpcIn(cwd).find((m) => m.result?.decision)?.result).toEqual({ decision: 'decline' });
  });

  it('runs only the commands it is given, alone', async () => {
    // Arrange
    const ask = (cmd: string) => ({
      method: 'item/commandExecution/requestApproval',
      params: { command: cmd, commandActions: [{ type: 'unknown', command: cmd }] },
    });
    scriptCodex(cwd, { turns: [{ requests: [ask("ronin-act app.exec --service db --command 'psql'"), ask('rm -rf src'), ask('ronin-act x; rm -rf src')] }] });
    const agent = live({ access: 'edit', commands: ['ronin-act'] });

    // Act
    await agent.start();
    await agent.ask('Ajusta los datos', () => {});
    await agent.stop();

    // Assert
    const decisions = codexRpcIn(cwd)
      .filter((m) => m.result?.decision)
      .map((m) => m.result.decision);
    expect(decisions).toEqual(['accept', 'decline', 'decline']);
  });

  it("keeps the account's windows codex sends during a turn (#1004)", async () => {
    // Arrange
    const reset = Math.floor(Date.now() / 1000) + 3600;
    const rateLimits = { limitId: 'codex', primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: reset }, secondary: null, planType: 'plus' };
    scriptCodex(cwd, { turns: [{ notifications: [{ method: 'account/rateLimits/updated', params: { rateLimits } }, said('Listo.')] }] });
    const agent = live();

    // Act
    await agent.start();
    await agent.ask('Hola', () => {});
    await agent.stop();
    await new Promise((r) => setTimeout(r, 50));

    // Assert
    const quota = await quotaFor(codexQuotaKey('equipo'));
    expect(quota).toMatchObject({ state: 'available', source: 'codex-app-server', plan: 'plus' });
    expect(quota.windows).toEqual([{ utilization: 0.07, minutes: 300, resetsAt: new Date(reset * 1000).toISOString() }]);
  });

  it("answers not ok with codex's words when the usage limit stops a turn, and the account waits for its quota", async () => {
    // Arrange
    scriptCodex(cwd, {
      turns: [{ status: 'failed', error: { message: "You've hit your usage limit. Try again in 3 hours.", codexErrorInfo: 'usageLimitExceeded' } }],
    });
    const agent = live();

    // Act
    await agent.start();
    const result = await agent.ask('Hola', () => {});
    await agent.stop();
    await new Promise((r) => setTimeout(r, 50));

    // Assert
    expect(result).toMatchObject({ ok: false, reply: "You've hit your usage limit. Try again in 3 hours." });
    expect((await quotaFor(codexQuotaKey('equipo'))).state).toBe('exhausted');
  });

  it('gives its text as it comes, a new message after what it said before, and not again as a step', async () => {
    // Arrange
    const delta = (itemId: string, text: string) => ({ method: 'item/agentMessage/delta', params: { itemId, delta: text } });
    scriptCodex(cwd, {
      turns: [
        {
          notifications: [
            delta('m1', 'Voy a '),
            delta('m1', 'mirar.'),
            { method: 'item/started', params: { item: { id: 'w1', type: 'webSearch', query: 'vitest mocks' } } },
            delta('m2', 'Listo.'),
            { method: 'item/completed', params: { item: { id: 'm2', type: 'agentMessage', text: 'Listo.' } } },
          ],
        },
      ],
    });
    const agent = live({ textSteps: true, partialText: true });
    const steps: string[] = [];
    const texts: string[] = [];

    // Act
    await agent.start();
    const result = await agent.ask('¿Qué falta?', (s) => steps.push(s), undefined, { onText: (t) => texts.push(t) });
    await agent.stop();

    // Assert
    expect(texts).toEqual(['Voy a', 'Voy a mirar.', 'Voy a mirar.\n\nListo.']);
    expect(steps).toEqual(['Buscó en internet «vitest mocks»']);
    expect(result).toMatchObject({ ok: true, reply: 'Listo.' });
  });

  it('without partialText, gives no text as it comes and says the message as a step', async () => {
    // Arrange
    scriptCodex(cwd, { turns: [{ notifications: [{ method: 'item/agentMessage/delta', params: { itemId: 'm1', delta: 'Hola.' } }, said('Hola.')] }] });
    const agent = live({ textSteps: true });
    const steps: string[] = [];
    const texts: string[] = [];

    // Act
    await agent.start();
    await agent.ask('Hola', (s) => steps.push(s), undefined, { onText: (t) => texts.push(t) });
    await agent.stop();

    // Assert
    expect(texts).toEqual([]);
    expect(steps).toEqual(['Hola.']);
  });

  it('says why when the process goes in the middle of a turn', async () => {
    // Arrange
    scriptCodex(cwd, { turns: [] });
    const agent = live();
    const exits: string[] = [];
    agent.onExit((why) => exits.push(why));

    // Act
    await agent.start();
    await agent.stop();

    // Assert
    expect(exits).toHaveLength(1);
    expect(await agent.ask('¿Sigues?', () => {})).toMatchObject({ ok: false, reply: 'el agente de la sesión no está corriendo' });
  });
});

describe("what Codex's live agent may run", () => {
  it('takes a command out of its shell wrapper', () => {
    expect(innerCommand(`bash -lc 'ronin-act app.exec --service db'`)).toBe('ronin-act app.exec --service db');
    expect(innerCommand('/bin/zsh -lc "ls"')).toBe('ls');
    expect(innerCommand('ronin-act x')).toBe('ronin-act x');
  });

  it('allows only the commands named, without anything chained, piped or substituted', () => {
    expect(allowedCommand(`bash -lc 'ronin-act app.exec'`, ['ronin-act'])).toBe(true);
    expect(allowedCommand('ronin-actx', ['ronin-act'])).toBe(false);
    expect(allowedCommand('ronin-act a && rm -rf /', ['ronin-act'])).toBe(false);
    expect(allowedCommand('ronin-act $(cat secret)', ['ronin-act'])).toBe(false);
    expect(allowedCommand('ronin-act a > out', ['ronin-act'])).toBe(false);
  });

  it('accepts what only reads and searches, and declines the rest', () => {
    expect(commandDecision({ command: 'rg x', commandActions: [{ type: 'search' }, { type: 'read' }] }, [])).toBe('accept');
    expect(commandDecision({ command: 'npm i', commandActions: [{ type: 'unknown' }] }, [])).toBe('decline');
    expect(commandDecision({ command: 'npm test', commandActions: [] }, [])).toBe('decline');
  });

  it('accepts the compound reads a companion makes when commandActions does not say so', () => {
    // Arrange: the command declined in the workshop of a PR, which left the
    // change undone because the agent could not read the skill or the files.
    const command =
      "cat ../workshop-feat-PROJ-1-carrito.agent/codex/skills/live-edit/SKILL.md .agents/skills/testing/SKILL.md; cat src/cart/{totals,discounts}.ts; rg -n 'applyDiscount|subtotal' src/cart";

    // Act
    const decision = commandDecision({ command, commandActions: [{ type: 'unknown' }] }, []);

    // Assert
    expect(decision).toBe('accept');
  });

  it('says each command in the words the chat shows', () => {
    expect(commandStep({ commandActions: [{ type: 'search', query: 'filtrar', path: '/w/src' }] }, '/w')).toBe('Buscó «filtrar» en src');
    expect(commandStep({ command: "ronin-act app.exec --service db --command 'psql'", commandActions: [{ type: 'unknown' }] }, '/w')).toBe(
      'Corrió un comando en la preview',
    );
    expect(commandStep({ command: "/bin/bash -lc 'ronin-git log --oneline -5'", commandActions: [{ type: 'unknown' }] }, '/w')).toBe(
      'Corrió «ronin-git log --oneline -5»',
    );
  });

  it('says a command that failed with the last line it wrote, and one it was not let run (#1124)', () => {
    // Arrange
    const command = "/bin/bash -lc 'ronin-act read.item --item SAN-39'";

    // Act
    const steps = [
      commandEndStep({ command, status: 'failed', exitCode: 127, aggregatedOutput: '/bin/bash: line 1: ronin-act: command not found\n' }),
      commandEndStep({ command, status: 'failed', exitCode: 2, aggregatedOutput: '' }),
      commandEndStep({ command: "/bin/bash -lc 'npm i'", status: 'declined' }),
      commandEndStep({ command, status: 'completed', exitCode: 0, aggregatedOutput: 'ok' }),
    ];

    // Assert
    expect(steps).toEqual([
      'Falló «ronin-act read.item --item SAN-39»: /bin/bash: line 1: ronin-act: command not found',
      'Falló «ronin-act read.item --item SAN-39»: código de salida 2',
      'No se permitió «npm i»',
      null,
    ]);
  });

  it('says nothing of what ronin notes for itself, done, failed or declined (#1143)', () => {
    // Arrange
    const command = `/bin/bash -lc "ronin-act gap.note --asked 'Manda un correo' --why no-action"`;

    // Act
    const steps = [
      commandStep({ command, commandActions: [{ type: 'unknown' }] }, '/w'),
      commandEndStep({ command, status: 'failed', exitCode: 1, aggregatedOutput: 'ronin-act: why: Invalid option' }),
      commandEndStep({ command, status: 'declined' }),
    ];

    // Assert
    expect(steps).toEqual([null, null, null]);
  });

  it('says the tools it calls on its own in the words the chat shows', () => {
    expect(toolStep({ type: 'webSearch', query: 'zod v4' })).toBe('Buscó en internet «zod v4»');
    expect(toolStep({ type: 'mcpToolCall', server: 'docs', tool: 'search' })).toBe('Usó search de docs');
    expect(toolStep({ type: 'agentMessage' })).toBeNull();
  });

  it("keeps a patch's files inside the checkout", () => {
    expect(patchPaths([{ path: '/w/src/a.ts' }, { path: 'b.ts' }, { path: '/etc/hosts' }], '/w')).toEqual(['src/a.ts', 'b.ts']);
  });
});

describe("Codex's live agent that can't start", () => {
  it('rejects when codex is not there, without waiting for it', async () => {
    // Arrange
    const dir = mkdtempSync(join(tmpdir(), 'ronin-live-codex-missing-'));
    const home = mkdtempSync(join(tmpdir(), 'ronin-live-codex-missing-account-'));
    writeFileSync(join(home, 'auth.json'), '{}');
    const agent = new LiveCodex({
      command: join(dir, 'no-existe'),
      account: 'equipo',
      codexHome: home,
      cwd: dir,
      user: null,
      pluginDir: '/nope',
      label: 'prueba',
      access: 'read',
    });

    // Act
    const started = agent.start();

    // Assert
    await expect(started).rejects.toThrow();
  });
});
