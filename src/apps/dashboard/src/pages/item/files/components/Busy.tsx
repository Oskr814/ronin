import type { ReactNode } from 'react';

// What a send or a discard of the changes asked of ronin is doing (#1262):
// the spinner beside its words, «Enviando…», on their line, announced. The
// same in Archivos' bar, the chat's and the box that sends them.
export function Busy({ children }: { children: ReactNode }) {
  return (
    <span className="busy" role="status">
      <span className="dot live" aria-hidden="true" />
      {children}
    </span>
  );
}
