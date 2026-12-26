import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { liveArgs } = await import('@platform/integrations/claude/live.js');
const { spawnClaudeStream } = await import('@platform/integrations/claude/process.js');
const { converse: converseIn } = await import('./live.js');

// The scripted claude of the demo (#1018) in a live conversation: one
// process for the whole session, a turn per message, as ronin's LiveClaude
// drives it (live.ts) with spawnClaudeStream and its own command line. It
// runs from source through tsx, as run.test.ts does.

const MAIN = join(import.meta.dirname, 'main.ts');
const TSX = import.meta.resolve('tsx');
const SLOW = 30_000;

type Event = Record<string, any>;

let dir: string;
let checkout: string;

beforeEach(() => {
  // The real path, as the process sees its own folder: on macOS /var is a link.
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'ronin-scripted-live-')));
  checkout = join(dir, 'checkout');
  mkdirSync(checkout);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Conversation {
  events: Event[];
  // Sends a message and waits for the result of its turn.
  ask(text: string): Promise<Event>;
  send(message: unknown): void;
  next(type: string): Promise<Event>;
  stop(): Promise<void>;
}

async function converse(opts: { resume?: string; fork?: boolean; partialText?: boolean; configDir?: string } = {}): Promise<Conversation> {
  const events: Event[] = [];
  const waiting: Array<{ type: string; seen: number; done: (e: Event) => void; fail: (e: Error) => void }> = [];
  const { configDir, ...given } = opts;
  const args = liveArgs({ pluginDir: join(dir, 'plugin'), access: 'edit', ...given });
  // Its sessions under a home of the test's own, or the config dir given.
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}) };

  const stream = await spawnClaudeStream({
    command: process.execPath,
    args: ['--import', TSX, MAIN, ...args],
    cwd: checkout,
    env,
    label: 'guionado',
    onEvent: (event) => {
      events.push(event);
      for (const w of [...waiting]) {
        const found = events.slice(w.seen).find((e) => e.type === w.type);
        if (!found) continue;

        waiting.splice(waiting.indexOf(w), 1);
        w.done(found);
      }
    },
    // Gone before what's awaited: it fails now, not at the test's timeout.
    onExit: (why) => {
      for (const w of waiting.splice(0)) w.fail(new Error(`${why} antes de ${w.type}`));
    },
  });

  const next = (type: string) => new Promise<Event>((done, fail) => waiting.push({ type, seen: events.length, done, fail }));

  return {
    events,
    next,
    send: (message) => stream.send(message),
    ask: (text) => {
      const result = next('result');
      stream.send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });

      return result;
    },
    stop: () => stream.stop(),
  };
}

const intro =
  'Usa la skill ronin:write-spec. Eres ronin, en la conversación del spec del issue #7 de northwind/shoppingcart.\n\nEl spec va en la carpeta docs/specs/descuento/ (spec.md, design.md y assets/, como dice la skill).';
const specFile = () => join(checkout, 'docs/specs/descuento/spec.md');
const sections = () => readFileSync(specFile(), 'utf8').match(/^## /gm)?.length ?? 0;

describe('the scripted claude in a live conversation', () => {
  it(
    'writes a section of the spec on each turn and stays up for the next one',
    async () => {
      const live = await converse();

      const first = await live.ask(`${intro}\n\nQueremos un descuento en el carrito.`);
      const second = await live.ask('Que sea por cliente.');
      await live.stop();

      expect(first).toMatchObject({ type: 'result', is_error: false });
      expect(second).toMatchObject({ type: 'result', is_error: false });
      expect(second.session_id).toBe(first.session_id);
      expect(sections()).toBe(2);
      const writes = live.events.flatMap((e) => (e.type === 'assistant' ? e.message.content : [])).filter((b: Event) => b.type === 'tool_use');
      expect(writes.map((b: Event) => [b.name, b.input.file_path])).toEqual([
        ['Write', specFile()],
        ['Write', specFile()],
      ]);
      expect(first.result).toMatch(/<!-- ronin:turn \{.*"changed".*\} -->/);
    },
    SLOW,
  );

  it(
    'goes on as the same skill in a process that resumes the session',
    async () => {
      const live = await converse();
      const first = await live.ask(`${intro}\n\nQueremos un descuento en el carrito.`);
      await live.ask('Que sea por cliente.');
      await live.stop();

      const resumed = await converse({ resume: first.session_id });
      const third = await resumed.ask('(Retomas la conversación donde quedó.)\n\nAgrega el tope del descuento.');
      await resumed.stop();

      expect(third).toMatchObject({ type: 'result', is_error: false, session_id: first.session_id });
      expect(third.result).not.toMatch(/no tiene guion/);
      expect(sections()).toBe(3);
    },
    SLOW,
  );

  it(
    'goes on as the same skill in a copy of the session, under an id of its own',
    async () => {
      const live = await converse();
      const first = await live.ask(`${intro}\n\nQueremos un descuento en el carrito.`);
      await live.stop();

      const forked = await converse({ resume: first.session_id, fork: true });
      const next = await forked.ask('Que sea por cliente.');
      await forked.stop();

      expect(next.session_id).not.toBe(first.session_id);
      expect(next.result).not.toMatch(/no tiene guion/);
      expect(sections()).toBe(2);
    },
    SLOW,
  );

  it(
    'answers that it has no script for a skill it does not know',
    async () => {
      const live = await converse();

      const result = await live.ask('Usa la skill ronin:otra. Algo.');
      await live.stop();

      expect(result).toMatchObject({ type: 'result', is_error: false, result: 'El claude guionado no tiene guion para esta conversación' });
    },
    SLOW,
  );

  it(
    'shows its reply as it comes when asked for partial messages',
    async () => {
      const live = await converse({ partialText: true });

      const result = await live.ask(`${intro}\n\nQueremos un descuento en el carrito.`);
      await live.stop();

      const deltas = live.events.filter((e) => e.type === 'stream_event' && e.event.type === 'content_block_delta').map((e) => e.event.delta.text);
      expect(deltas.join('')).toBe(result.result);
    },
    SLOW,
  );

  it(
    'writes the scripted files of a live edit and replies with the commit',
    async () => {
      const live = await converse();

      const result = await live.ask('Usa la skill ronin:live-edit. Cambio que pide persona.\n\nEl pedido: que diga cuánto se ahorra.');
      await live.stop();

      expect(result).toMatchObject({ is_error: false, result: expect.stringMatching(/\nCommit: .+$/) });
      const writes = live.events.flatMap((e) => (e.type === 'assistant' ? e.message.content : [])).filter((b: Event) => b.type === 'tool_use');
      expect(writes.length).toBeGreaterThan(0);
      for (const w of writes) expect(existsSync(w.input.file_path)).toBe(true);
    },
    SLOW,
  );

  it(
    'answers the models on initialize',
    async () => {
      const live = await converse();

      const answer = live.next('control_response');
      live.send({ type: 'control_request', request_id: 'ronin-models', request: { subtype: 'initialize' } });
      const response = await answer;
      await live.stop();

      expect(response.response).toMatchObject({ subtype: 'success', request_id: 'ronin-models' });
      expect(response.response.response.models.length).toBeGreaterThan(0);
    },
    SLOW,
  );

  it(
    'ends the turn under way without an error when it is interrupted',
    async () => {
      const live = await converse();

      const result = live.next('result');
      live.send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `${intro}\n\nQueremos un descuento.` }] } });
      live.send({ type: 'control_request', request_id: 'stop-1', request: { subtype: 'interrupt' } });
      const ended = await result;
      const after = await live.ask('Que sea por cliente.');
      await live.stop();

      expect(ended).toMatchObject({ type: 'result', is_error: false, result: '' });
      expect(after).toMatchObject({ type: 'result', is_error: false });
      expect(sections()).toBe(1);
    },
    SLOW,
  );

  it(
    'goes on as the same skill when it cannot keep the session on disk',
    async () => {
      const configDir = join(dir, 'config');
      mkdirSync(configDir);
      // Where it keeps the sessions is a file: it can't make the directory.
      writeFileSync(join(configDir, 'scripted-claude'), '');
      const live = await converse({ configDir });

      const first = await live.ask(`${intro}\n\nQueremos un descuento en el carrito.`);
      const second = await live.ask('Que sea por cliente.');
      await live.stop();

      expect(first).toMatchObject({ type: 'result', is_error: false });
      expect(second).toMatchObject({ type: 'result', is_error: false });
      expect(second.result).not.toMatch(/no tiene guion/);
      expect(sections()).toBe(2);
    },
    SLOW,
  );

  it(
    'keeps the session in the config dir of the user that runs it',
    async () => {
      const configDir = join(dir, 'config');
      const live = await converse({ configDir });
      const first = await live.ask(`${intro}\n\nQueremos un descuento en el carrito.`);
      await live.stop();

      const resumed = await converse({ configDir, resume: first.session_id });
      const second = await resumed.ask('Que sea por cliente.');
      await resumed.stop();

      expect(existsSync(join(configDir, 'scripted-claude', `${first.session_id}.json`))).toBe(true);
      expect(existsSync(join(dir, 'scripted-claude'))).toBe(false);
      expect(second.result).not.toMatch(/no tiene guion/);
      expect(sections()).toBe(2);
    },
    SLOW,
  );
});

describe('the turns of the scripted claude', () => {
  it('play the next turn after one whose output failed', async () => {
    const input = new PassThrough();
    const lines: string[] = [];
    let failed = false;
    const print = (line: string) => {
      if (!failed) {
        failed = true;
        throw new Error('write EPIPE');
      }

      lines.push(line);
    };
    const turn = (text: string) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`;

    const done = converseIn([], input, print);
    input.write(turn('Usa la skill ronin:otra. Uno.'));
    input.end(turn('Usa la skill ronin:otra. Dos.'));
    const code = await done;

    expect(code).toBe(0);
    expect(lines.map((l) => JSON.parse(l).type)).toContain('result');
  });
});
