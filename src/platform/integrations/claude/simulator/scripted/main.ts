import { startStream } from './emit.js';
import { converse } from './live.js';
import { loadScript } from './script.js';
import { SKILLS, skillOf, textsFor } from './skills.js';

// The scripted claude of the demo (#1018): bin/scripted-claude, set as
// CLAUDE_COMMAND, stands in for `claude -p`. ronin calls it as it calls
// claude (integrations/claude/process.ts), in the run's worktree: the skill
// comes from the prompt's first line, and what it does with it from
// skills.ts and demo/agent-script.json. It prints stream-json as claude
// does and exits with 0, or with 1 when a step fails. With
// `--input-format stream-json` it's a live conversation instead (live.ts).

async function main(argv: string[]): Promise<number> {
  const prompt = argv[argv.indexOf('-p') + 1] ?? '';
  const skill = skillOf(prompt) ?? '';
  const emit = startStream();

  try {
    // Inside: without its script, the run still ends with a result.
    const script = loadScript()[skill];
    const play = SKILLS[skill];

    if (!script || !play) {
      emit.finish(`El claude guionado no tiene guion para ${skill || 'este pedido'}`);

      return 0;
    }

    const run = { cwd: process.cwd(), prompt, script, emit };
    const summary = await play(run, await textsFor(run));
    emit.finish(summary);

    return 0;
  } catch (error) {
    emit.finish(`El claude guionado no pudo terminar ${skill || 'el pedido'}: ${(error as Error).message}`, true);

    return 1;
  }
}

const argv = process.argv.slice(2);
const live = argv[argv.indexOf('--input-format') + 1] === 'stream-json';

process.exitCode = live ? await converse(argv) : await main(argv);
