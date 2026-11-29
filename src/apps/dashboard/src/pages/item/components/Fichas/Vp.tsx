import type { ReactElement } from 'react';

const VP_ICON: Record<string, ReactElement> = {
  mobile: (
    <svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true">
      <rect x=".75" y=".75" width="8.5" height="10.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  ),
  desktop: (
    <svg width="13" height="11" viewBox="0 0 13 11" aria-hidden="true">
      <rect x=".75" y=".75" width="11.5" height="7.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M4 10.25h5" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  ),
};

export const Vp = ({ v }: { v: string }) => (
  <span className="vp">
    {VP_ICON[v] ?? null}
    {v}
  </span>
);
