import type { ReactNode } from 'react';

// ronin's answers start with an emoji, for GitHub ("🚀 Preview de … lista").
// In the tablero that emoji is an icon of its own, in the tablero's colors.

const svg = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    {d}
  </svg>
);
const ICONS: Record<string, [string, ReactNode]> = {
  launch: ['ok', svg(<path d="M5 12l5 5 9-10" />)],
  ok: ['ok', svg(<path d="M5 12l5 5 9-10" />)],
  stop: ['idle', svg(<rect x="6" y="6" width="12" height="12" rx="2" />)],
  warn: [
    'warn',
    svg(
      <>
        <path d="M12 4l9 16H3z" />
        <path d="M12 10v4M12 17h.01" />
      </>,
    ),
  ],
  error: [
    'crit',
    svg(
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M9 9l6 6M15 9l-6 6" />
      </>,
    ),
  ],
  update: [
    'run',
    svg(
      <>
        <path d="M20 11a8 8 0 0 0-14.5-4.5L4 8" />
        <path d="M4 4v4h4" />
        <path d="M4 13a8 8 0 0 0 14.5 4.5L20 16" />
        <path d="M20 20v-4h-4" />
      </>,
    ),
  ],
  merge: [
    'run',
    svg(
      <>
        <circle cx="6" cy="5" r="2" />
        <circle cx="6" cy="19" r="2" />
        <circle cx="18" cy="12" r="2" />
        <path d="M6 7v10M6 7c0 4 4 5 10 5" />
      </>,
    ),
  ],
};
const EMOJI: Record<string, string> = { '🚀': 'launch', '✅': 'ok', '🛑': 'stop', '⚠': 'warn', '❌': 'error', '🔄': 'update', '🔀': 'merge' };
const LEAD = /^\s*(\p{Extended_Pictographic})️?\s*/u;

// The text without its leading emoji, and the icon for it; an emoji that
// isn't known just goes, without an icon.
export function leadIcon(text: string): { icon: ReactNode; text: string } {
  const m = LEAD.exec(text);
  if (!m) return { icon: null, text };
  const known = ICONS[EMOJI[m[1]] ?? ''];
  return { icon: known ? <span className={`lead-ic ${known[0]}`}>{known[1]}</span> : null, text: text.slice(m[0].length) };
}
