import type { TrackingIssue } from '@domains/model/types.js';
import { modelWrites } from '@domains/model/writes.js';
import { goesOnAlone } from '@domains/develop/autonomy/changes.js';
import { log } from '@platform/logger.js';
import { nameOf, targetOf } from '../work.js';

// Whether a change of the work goes on without a person's review (#1450),
// for its internal review: `pr`, its pull request, if it has one. When it
// can't be read, a person reviews it.
export async function aloneOf(issue: TrackingIssue, pr?: number): Promise<{ alone?: true }> {
  try {
    return (await goesOnAlone(await modelWrites().technical(targetOf(issue)), pr)) ? { alone: true } : {};
  } catch (error) {
    log.error(`${nameOf(issue)}: no se pudo leer si su cambio sigue solo`, error);

    return {};
  }
}
