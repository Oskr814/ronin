// What a block on failing checks says (docs/BLOCKING.md): which ones fail,
// with their link, and what ronin tried.
import type { BlockReason } from '@domains/develop/planner/types.js';
import { failingChecksOf } from '@domains/model/repo-code.js';
import type { BlockerNotification } from '@platform/notify/notifier.js';
import { log } from '@platform/logger.js';
import { fixReportsOf } from '@platform/state/local-state.js';

export const FAILING: readonly BlockReason[] = ['checks_failing', 'same_failure', 'not_converging'];

// Never throws: unread, the work blocks all the same, with its reason.
export async function failingBlock(prNumber: number): Promise<Pick<BlockerNotification, 'checks' | 'excerpt'>> {
  try {
    const [checks, reports] = await Promise.all([failingChecksOf(prNumber), fixReportsOf(prNumber)]);

    return { checks, excerpt: `Pull request #${prNumber}. ${triedText(reports)}` };
  } catch (error) {
    log.error(`pull request #${prNumber}: no se pudieron leer los checks que lo bloquean`, error);

    return {};
  }
}

// `reports`: one per run that tried to fix them, '' for one that said nothing.
export function triedText(reports: string[]): string {
  if (reports.length === 0) return 'ronin ya intentó arreglarlo.';

  const times = reports.length === 1 ? '1 vez' : `${reports.length} veces`;
  const last = reports.at(-1);

  return `ronin intentó arreglarlo ${times}.${last ? ` En el último intento: ${last}` : ''}`;
}
