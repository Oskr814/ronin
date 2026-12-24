import type { Program } from './query.js';

// How an install goes, in words (#1381).

export type Going = Pick<Program, 'step' | 'got' | 'bytes' | 'elapsedMs' | 'quietMs'>;

export const mb = (bytes: number) => Math.round(bytes / 1e6);

// Without data for longer than this, it's said.
export const QUIET_MS = 3_000;
export const isQuiet = (p: Going) => p.step === 'installing' && p.quietMs > QUIET_MS;

// By the pace of the whole download, so it doesn't jump with each piece. In
// seconds only by tens; the last ones aren't said.
export function leftText({ got, bytes, elapsedMs }: Going): string {
  if (elapsedMs < 3_000 || got <= 0) return '';

  const seconds = ((bytes - got) / got) * (elapsedMs / 1000);
  if (seconds < 15) return '';
  if (seconds <= 50) return `quedan ${Math.ceil(seconds / 10) * 10} s`;

  const minutes = Math.round(seconds / 60) || 1;

  return minutes === 1 ? 'queda 1 min' : `quedan ${minutes} min`;
}

// `shown`: how much the bar shows, a little behind what came. `short`: what a
// notice has room for.
export function amountText(p: Going, shown = p.got, short = false): string {
  if (p.step === 'checking') return 'Comprobando…';

  const amount = `${mb(shown)} de ${mb(p.bytes)} MB`;
  if (isQuiet(p)) return short ? 'Esperando la conexión…' : `${amount} · esperando la conexión…`;
  const left = leftText(p);

  return short ? left || amount : [amount, left].filter(Boolean).join(' · ');
}

export function retryText(retryAt: string | null, now = Date.now()): string {
  if (!retryAt) return '';
  const minutes = Math.ceil((Date.parse(retryAt) - now) / 60_000);

  return minutes > 0 ? `Se vuelve a intentar solo en ${minutes} min.` : 'Se vuelve a intentar solo en un momento.';
}
