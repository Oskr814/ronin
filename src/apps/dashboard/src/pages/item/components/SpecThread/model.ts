import { answering, type SpecMessage, type SpecSession } from '@apps/dashboard/src/lib/spec.js';

export const RONIN = 'ronin';

export function status(session: SpecSession, messages: SpecMessage[], ref: (n: number) => string): string {
  if (session.status === 'closed') return session.outcome === 'merged' ? 'mergeado' : session.outcome === 'failed' ? 'no se pudo' : 'detenido';
  if (session.prState === 'requested' || session.prState === 'opening') return 'ronin lo revisa para abrirlo';
  if (answering(messages)) return 'ronin responde';

  return session.prNumber ? ref(session.prNumber) : 'borrador';
}

// The answer whose suggestions are buttons: ronin's last, while nobody has written after it.
export function lastAnswer(messages: SpecMessage[]): number {
  const i = messages.findLastIndex((m) => m.author === RONIN && m.status === 'done');

  return i >= 0 && !messages.slice(i + 1).some((m) => m.author !== RONIN || m.status === 'working') ? i : -1;
}
