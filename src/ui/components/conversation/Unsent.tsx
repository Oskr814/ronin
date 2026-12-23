import type { ReactNode } from 'react';

// The changes asked of ronin not sent yet, over a conversation's box: how
// many and where to see them. The same in the dashboard's chat and the
// preview's: the preview's, with no Archivos beside it, brings its buttons.
export function Unsent({ count, see, children }: { count: number; see: ReactNode; children?: ReactNode }) {
  return (
    <div className="cv-unsent">
      <b>{count === 1 ? '1 cambio sin enviar' : `${count} cambios sin enviar`}</b>
      {see}
      <span className="sp" />
      {children}
    </div>
  );
}
