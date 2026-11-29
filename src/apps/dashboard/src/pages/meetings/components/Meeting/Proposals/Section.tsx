import type { ReactNode } from 'react';

export function Section({ title, n, hint, children }: { title: string; n: number; hint?: string; children: ReactNode }) {
  if (!n) return null;
  return (
    <section className="reu-sec">
      <h2>
        {title} <span className="c">{n}</span>
        {hint && <span className="hint">{hint}</span>}
      </h2>
      {children}
    </section>
  );
}
