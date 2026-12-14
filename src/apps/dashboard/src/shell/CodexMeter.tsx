import { dayMonth, hhmm, pct, untilShort } from '../lib/format.js';
import { short } from '@ui/time.js';
import type { S } from './state.js';
import { loginLost, outTitle } from './quota-text.js';

// A Codex account in the status bar (#1004), like a Claude account's meter:
// the bar is its shortest window, the next one beside it. Its windows are
// the ones codex measured with ronin's last run (a paid plan, 5 hours and
// a week; a free one, a single window of 30 days), from the quota registry.

type Quota = NonNullable<typeof S.snap>['quotas'][number];

interface CodexWindow {
  utilization: number;
  minutes: number | null;
  resetsAt: string | null;
}

const windowsOf = (quota: Quota): CodexWindow[] => (Array.isArray(quota.windows) ? (quota.windows as unknown as CodexWindow[]) : []);

// What a window is called: «5 h», «semana», «30 días».
export function windowName(minutes: number | null): string {
  if (minutes === null) return 'ventana';
  if (minutes === 10_080) return 'semana';
  if (minutes < 1_440) return `${Math.round(minutes / 60)} h`;

  return `${Math.round(minutes / 1_440)} días`;
}

// When it resets, said as fits its length: the hour within a day, the day after.
const resetText = (w: CodexWindow) =>
  `${w.minutes === 10_080 ? 'la semana' : `la ventana de ${windowName(w.minutes)}`} se reinicia ${
    w.minutes !== null && w.minutes < 1_440 ? `a las ${hhmm(w.resetsAt!)}` : `el ${dayMonth(w.resetsAt!)}`
  }`;

export function CodexMeter({ quota }: { quota: Quota }) {
  const now = Date.now();
  const lost = loginLost(quota);
  const out = quota.state === 'exhausted' && quota.resetAt ? quota : null;
  // Only windows still running: one past its reset says nothing of now.
  const fresh = windowsOf(quota).filter((w) => w.resetsAt && Date.parse(w.resetsAt) > now);
  const [first, second] = fresh;
  const measured = typeof quota.measuredAt === 'string' ? `, medido hace ${short(now - Date.parse(quota.measuredAt))}` : '';
  const title =
    `Cuenta de Codex ${quota.name}${typeof quota.plan === 'string' ? ` (plan ${quota.plan})` : ''}${measured}` +
    (fresh.length ? `. ${fresh.map(resetText).join(', ')}` : '') +
    (out ? `. ${outTitle(out)}` : '');
  const value =
    out && lost
      ? 'sin sesión'
      : out
        ? `sin cuota hasta ${untilShort(out.resetAt!)}`
        : first
          ? `${pct(first.utilization)} ${windowName(first.minutes)}`
          : 'se reinició';
  return (
    <span className={`meter${out ? ' out' : ''}`} title={title}>
      Codex {quota.name}
      <span className="m">
        <span className={first && first.utilization >= 0.75 ? 'hot' : ''} style={{ width: `${first ? Math.min(100, first.utilization * 100) : 0}%` }} />
      </span>
      <b>{value}</b>
      {second ? (
        <span className="hide-m">
          {pct(second.utilization)} {windowName(second.minutes)}
        </span>
      ) : null}
    </span>
  );
}

// Shown once it was measured, or while it's out.
export const showsCodex = (quota: Quota) => quota.kind === 'codex' && (windowsOf(quota).length > 0 || (quota.state === 'exhausted' && Boolean(quota.resetAt)));
