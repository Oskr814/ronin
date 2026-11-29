import type { ReactNode } from 'react';

export function Meta({ parts }: { parts: ReactNode[] }) {
  const shown = parts.filter(Boolean);
  return shown.length ? <div className="reu-meta">{shown}</div> : null;
}
