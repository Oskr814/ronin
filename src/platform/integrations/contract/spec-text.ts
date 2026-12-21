import type { PlacedSpec } from './issues.js';

// GitHub's limit on an issue's text, with room for what a person wrote.
const TEXT_MAX = 50_000;

// A spec approved in ronin as a tracker's text (#1141): the link to it in
// ronin, then its spec.md without its title, which the issue or the epic
// already has, cut if it doesn't fit, as the link has it whole.
export function specText(spec: PlacedSpec): string {
  const link = spec.link ? `[El spec, aprobado en ronin](${spec.link})` : '';
  const room = TEXT_MAX - link.length;
  const main = (spec.files.find((f) => f.path === 'spec.md')?.content ?? '').replace(/^\s*#\s+.*\n/, '').trim();
  const cut = main.length > room ? `${main.slice(0, room)}…\n\n_El spec sigue en ronin._` : main;

  return [link, cut].filter(Boolean).join('\n\n');
}
