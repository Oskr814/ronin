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
