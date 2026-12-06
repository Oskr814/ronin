import type { ReactNode } from 'react';
import { ComposerFrame } from '@apps/portal/src/components/Composer.js';

// A question before something that can't be undone.
export function Confirm({
  title,
  children,
  error,
  sending,
  label,
  busyLabel,
  backLabel = 'Volver',
  onBack,
  onGo,
}: {
  title: string;
  children: ReactNode;
  error: string | null;
  sending: boolean;
  label: string;
  busyLabel: string;
  backLabel?: string;
  onBack: () => void;
  onGo: () => void;
}) {
  return (
    <ComposerFrame error={error}>
      <div className="confirm">
        <b>{title}</b>
        {children}
        <div className="confirm-f">
          <button className="btn" disabled={sending} onClick={onBack}>
            {backLabel}
          </button>
          <button className="btn primary" disabled={sending} onClick={onGo}>
            {sending ? busyLabel : label}
          </button>
        </div>
      </div>
    </ComposerFrame>
  );
}
