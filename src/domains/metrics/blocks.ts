export { listBlockEvents, MAX_BLOCK_EVENTS, recordBlockEvent, type BlockEvent } from '@platform/notify/block-log.js';

// The reasons notifyBlocker gets are sentences (tick.ts, spec-flow.ts), some
// with an error message inside; Métricas groups them the way
// docs/BLOCKING.md does.
const CATEGORIES: Array<[RegExp, string]> = [
  [/necesita información/i, 'Falta información'],
  [/review sin converger/i, 'Review que no converge'],
  [/CI nunca reportó/i, 'CI que nunca termina'],
  [/E2E|falla de CI/i, 'E2E que no converge'],
  [/retarget/i, 'Stack sin retarget'],
  // The first, as the blocks said it before B3 (#501).
  // «PR» in the blocks recorded before #611.
  [/checklist de slices|no tiene slices|slices sin (PR|pull request)/i, 'Plan vacío o slices huérfanas'],
  [/Excepción no manejada/i, 'Errores repetidos'],
];

export function blockCategory(reason: string): string {
  return CATEGORIES.find(([re]) => re.test(reason))?.[1] ?? 'Otro';
}
