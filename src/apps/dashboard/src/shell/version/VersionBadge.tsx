import type { ReactNode } from 'react';
import { useVersion } from './query.js';

const ICON = { new: 'M12 4v15M5.5 12.5 12 19l6.5-6.5', going: 'M12 4a8 8 0 1 1-8 8', failed: 'M12 4v9M12 19.5v.01' };

// The workspace's initials, with a badge while there's a version to install,
// one going in or one that failed (#1357). `enters`: the first time it's seen, it comes in with a bounce.
export function VersionBadge({ enters, children }: { enters?: boolean; children: ReactNode }) {
  const { kind, many } = useVersion();
  if (!kind) return children;

  return (
    <span className={`up-av ${kind}${many ? ' many' : ''}${enters ? ' enters' : ''}`}>
      {children}
      <i className="up-badge" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d={ICON[kind]} />
        </svg>
      </i>
    </span>
  );
}
