import type { ReactNode } from 'react';

// A good state, a bad one, or neither (one that isn't needed).
export type Tone = boolean | null;

// A role's state, next to its name, and an integration's, on its card.
export function Chip({ good, children }: { good: Tone; children: ReactNode }) {
  return <span className={good === null ? 'int-chip' : good ? 'int-chip ok' : 'int-chip bad'}>{children}</span>;
}
