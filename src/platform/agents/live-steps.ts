// What a conversation's agent says between steps, as a step: its first
// line, short. The same for every agent (integrations/*/live.ts).
export function textStep(text: string): string | null {
  const line = text
    .trim()
    .split('\n')[0]!
    .replace(/[*_`#>]/g, '')
    .trim();
  if (!line) return null;

  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

const MAX_COMMAND = 120;
const MAX_WHY = 160;

const oneLine = (text: string, max: number) => {
  const line = text.replace(/\s+/g, ' ').trim();

  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

// The command as a step names it (#1124): on one line, short. The
// preview's says where it runs rather than the service's command.
function commandOf(command: string): string {
  if (command.includes('app.exec')) return 'un comando en la preview';
  const line = oneLine(command, MAX_COMMAND);

  return line ? `«${line}»` : 'un comando';
}

// A command the agent ran, as a step: the command itself, for every agent.
export function ranStep(command: string): string {
  return `Corrió ${commandOf(command)}`;
}

// A command that failed: its last line of output says why (a `command not
// found`, the exit code), so the steps show what went wrong.
export function failedStep(command: string, output: string): string {
  const why = output
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);

  return `Falló ${commandOf(command)}${why ? `: ${oneLine(why, MAX_WHY)}` : ''}`;
}

// A command the agent wasn't let run (one out of its list).
export function declinedStep(command: string): string {
  return `No se permitió ${commandOf(command)}`;
}
