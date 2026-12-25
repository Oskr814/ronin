import type { ReactNode } from 'react';
import { useVersion } from './query.js';

// The workspace's initials, with a badge while there's a version to install
// (#1357). `enters`: the first time it's seen, it comes in with a bounce.
export function VersionBadge({ enters, children }: { enters?: boolean; children: ReactNode }) {
  const { next, many } = useVersion();
  if (!next) return children;

  return (
    <span className={`up-av${many ? ' many' : ''}${enters ? ' enters' : ''}`}>
      {children}
      <i className="up-badge" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d="M12 4v15M5.5 12.5 12 19l6.5-6.5" />
        </svg>
      </i>
    </span>
  );
}
