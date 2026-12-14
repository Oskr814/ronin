import { hhmm, when } from '../lib/format.js';
import type { S } from './state.js';

// What the status bar says of a quota that's out (#508), for a Claude or a
// Codex account's meter and the rest.

type Quota = NonNullable<typeof S.snap>['quotas'][number];

// An agent account that lost its login (#921): it waits like a quota, but
// for someone to sign it in again.
export const loginLost = (quota: Quota | null | undefined) => quota?.reason === 'login';

// Why a quota is out and until when, for a tooltip (#508).
export function outTitle(quota: Quota): string {
  if (loginLost(quota)) return `Perdió su sesión. ${typeof quota.hint === 'string' ? quota.hint : ''} ronin vuelve a probar a las ${hhmm(quota.resetAt!)}.`;

  const window = quota.window === 'seven_day' ? ': se agotó la semanal' : quota.window === 'five_hour' ? ': se agotó la ventana de 5 h' : '';
  return `Sin cuota hasta ${when(quota.resetAt)}${window}.${quota.resetEstimated ? ' No dijo cuándo vuelve: es cuando ronin vuelve a probar.' : ''}`;
}
