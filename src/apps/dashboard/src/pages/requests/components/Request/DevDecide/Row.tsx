import type { ReactNode } from 'react';

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="pd-dc-row">
      <div className="l">{label}</div>
      <div>{children}</div>
    </div>
  );
}
