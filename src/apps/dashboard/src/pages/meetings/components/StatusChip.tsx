import type { MeetingRow } from '@apps/dashboard/src/api.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { STATUS } from '../model.js';

export function StatusChip({ m }: { m: Pick<MeetingRow, 'status'> }) {
  const [cls, label] = STATUS[m.status] ?? ['idle', m.status];
  return (
    <span className={`chip ${cls}`}>
      {m.status === 'reading' && <Dot cls="run" />}
      {label}
    </span>
  );
}
