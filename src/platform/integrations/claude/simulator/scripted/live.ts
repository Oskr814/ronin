import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { init, result, says, toolUse } from '../fixtures.js';
import { loadScript, type SkillScript } from './script.js';
import { dirOfSession, rememberSkill, skillOfSession } from './sessions.js';
import { skillOf } from './skills.js';

// The scripted claude in a live conversation (#1018): `claude -p
// --input-format stream-json`, as ronin's LiveClaude drives it
// (integrations/claude/live.ts). One process for the whole session: each
// user message on stdin is a turn, played by the skill its first turn named
// (sessions.ts keeps it for a process that resumes the session), and ends
// with a `result`. The process goes when stdin closes.

export const NO_SCRIPT = 'El claude guionado no tiene guion para esta conversación';

// A beat before each step, as a real agent takes: the turn can be interrupted in it.
const PAUSE_MS = 150;

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

// What `initialize` answers, in claude's shapes (integrations/claude/models.ts).
const MODELS = [
  { value: 'default', resolvedModel: 'claude-opus-demo', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: EFFORTS },
  { value: 'opus', resolvedModel: 'claude-opus-demo', displayName: 'Opus', supportsEffort: true, supportedEffortLevels: EFFORTS },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-demo', displayName: 'Sonnet', supportsEffort: true, supportedEffortLevels: EFFORTS },
  { value: 'haiku', resolvedModel: 'claude-haiku-demo', displayName: 'Haiku', supportsEffort: false },
];

// Skills that are a whole conversation: their later turns don't name them.
const CONVERSATIONS = new Set(['write-spec']);

export interface LiveTurn {
  cwd: string;
  text: string;
  sessionId: string;
  script: SkillScript;
  // Writes a file as claude's Write tool does, which ronin counts as an edit.
  write(path: string, content: string): void;
  // A beat; throws once the turn is interrupted.
  pause(): Promise<void>;
}

type LiveSkill = (turn: LiveTurn) => Promise<string>;

export const LIVE_SKILLS: Record<string, LiveSkill> = {
  // A section of the spec per turn, from the script's, in the folder the first turn named.
  'write-spec': async (turn) => {
    const folder = specDirOf(turn.text) ?? dirOfSession(turn.sessionId) ?? '.';
    const file = join(turn.cwd, folder, 'spec.md');
    const sections = turn.script.sections ?? [];
    const before = existsSync(file) ? readFileSync(file, 'utf8') : `# ${turn.script.title ?? 'Spec'}\n`;
    const n = before.match(/^## /gm)?.length ?? 0;
    const section = sections[n] ?? { title: `Ajuste ${n + 1}`, body: 'Se ajustó el spec con lo que pidió el equipo.' };

    turn.write(file, `${before.trimEnd()}\n\n## ${section.title}\n\n${section.body}\n`);
    await turn.pause();

    const block = {
      suggestions: (section.suggestions ?? []).map((text, i) => ({ text, recommended: i === 0 })),
      changed: [{ file: 'spec.md', section: section.title }],
      ...(n + 1 >= sections.length ? { ready: true } : {}),
    };

    return `${section.reply ?? turn.script.reply ?? 'Listo.'}\n\n<!-- ronin:turn ${JSON.stringify(block)} -->`;
  },

  // Only the skill's JSON (plugin/skills/present-pr), over the files the prompt lists.
  'present-pr': async ({ text, script }) => {
    const paths = presentedPaths(text);

    return JSON.stringify({
      summary: [script.summary, script.body].filter(Boolean),
      files: paths.map((path) => ({ path, category: categoryOf(path), summary: script.files?.[path] ?? '' })),
      findings: [],
      questions: [],
    });
  },

  // The script's files, and its reply, which ends with the commit's subject.
  'live-edit': async ({ cwd, script, write }) => {
    for (const [path, content] of Object.entries(script.files ?? {})) write(join(cwd, path), content);

    return script.reply ?? 'Listo.\n\nCommit: Cambio de la demo';
  },
};

// What it reads in ronin's prompts of a conversation, as skills.ts's PROMPT.
export const specDirOf = (text: string): string | null => /El spec va en la carpeta (\S+?)\/? \(/.exec(text)?.[1] ?? null;

// The files present-pr's prompt lists, each `path (status, +n −m)`.
export function presentedPaths(text: string): string[] {
  const listed = /archivos, todos:\n```\n([\s\S]*?)\n```/.exec(text)?.[1] ?? '';

  return listed
    .split('\n')
    .map((line) => /^(.+) \(\w+, \+\d+ −\d+\)$/.exec(line)?.[1])
    .filter((path): path is string => Boolean(path));
}

function categoryOf(path: string): string {
  if (/\.(test|spec)\.\w+$/.test(path)) return 'tests';
  if (/\.mdx?$/.test(path)) return 'docs';

  return 'logic';
}

class Interrupted extends Error {}

// Without where to keep it, the session only loses its skill: the turn goes on.
function remember(sessionId: string, skill: string, dir: string | null): void {
  try {
    rememberSkill(sessionId, skill, dir ?? undefined);
  } catch {
    // A resumed process won't know the skill: it answers that it has no script.
  }
}

const textOf = (message: { message?: { content?: unknown } }): string => {
  const content = message.message?.content;
  if (typeof content === 'string') return content;

  return (Array.isArray(content) ? content : [])
    .filter((c): c is { type: 'text'; text: string } => c?.type === 'text')
    .map((c) => c.text)
    .join('\n\n');
};

export async function converse(
  argv: string[],
  input: NodeJS.ReadableStream = process.stdin,
  print: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Promise<number> {
  const flag = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const resume = flag('--resume');
  const sessionId = resume && !argv.includes('--fork-session') ? resume : randomUUID();
  const partial = argv.includes('--include-partial-messages');

  // A copy of the session goes on as its skill.
  const carried = resume && sessionId !== resume ? skillOfSession(resume) : null;
  if (resume && carried) remember(sessionId, carried, dirOfSession(resume));

  // The turns received, and the last of them an interrupt stopped.
  let received = 0;
  let interrupted = 0;
  let turns = Promise.resolve();

  const reply = (text: string) => {
    if (partial) {
      print(JSON.stringify({ type: 'stream_event', session_id: sessionId, event: { type: 'message_start' } }));
      for (const piece of text.match(/[^\n]*\n*|[^\n]+/g)?.filter(Boolean) ?? []) {
        print(
          JSON.stringify({
            type: 'stream_event',
            session_id: sessionId,
            event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } },
          }),
        );
      }
    }

    print(says(text));
    print(result({ text, sessionId, costUsd: 0 }));
  };

  const play = async (n: number, text: string, skill: string | null) => {
    const pause = async () => {
      await sleep(PAUSE_MS);
      if (n <= interrupted) throw new Interrupted();
    };

    try {
      print(init(sessionId));
      await pause();

      const run = skill ? LIVE_SKILLS[skill] : undefined;
      const script = skill ? loadScript()[skill] : undefined;
      if (!run || !script) {
        reply(NO_SCRIPT);
        return;
      }

      const write = (path: string, content: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
        print(toolUse('Write', { file_path: path, content }));
      };

      reply(await run({ cwd: process.cwd(), text, sessionId, script, write, pause }));
    } catch (error) {
      if (error instanceof Interrupted) print(result({ text: '', sessionId, costUsd: 0 }));
      else print(result({ text: `El claude guionado no pudo responder: ${(error as Error).message}`, sessionId, costUsd: 0, isError: true }));
    }
  };

  for await (const line of createInterface({ input })) {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }

    if (message.type === 'user') {
      const n = ++received;
      const text = textOf(message);
      // The skill as the turn arrives: an interrupted first turn still names it.
      const named = skillOf(text);
      if (named && CONVERSATIONS.has(named)) remember(sessionId, named, specDirOf(text));
      const skill = named ?? skillOfSession(sessionId);

      // A turn that fails even to say so doesn't stop the ones after it.
      turns = turns.then(() => play(n, text, skill)).catch(() => {});
      continue;
    }

    if (message.type !== 'control_request') continue;

    const subtype = message.request?.subtype;
    if (subtype === 'interrupt') interrupted = received;
    const response = subtype === 'initialize' ? { response: { models: MODELS } } : {};
    print(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, ...response } }));
  }

  await turns;

  return 0;
}
