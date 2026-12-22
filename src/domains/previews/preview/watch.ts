import { log } from '@platform/logger.js';
import { crashedServices, startService } from '@domains/runtime/app.js';
import type { PreviewCrash, PreviewState } from '../types.js';
import { patchPreview } from './state.js';

// A service of a preview up that goes down after its URL was handed over:
// its page still opens, and nothing works. The sweep starts it again, once;
// if it goes down again, the preview says so, and why. The caller holds the
// preview's lock.
export async function watchServices(state: Pick<PreviewState, 'prNumber' | 'dir' | 'crashed'>, now = new Date()): Promise<void> {
  const known = state.crashed ?? [];
  const down = (await crashedServices(state.dir)).filter((c) => !known.some((k) => k.service === c.service && k.again));
  if (down.length === 0) return;

  const crashes: PreviewCrash[] = [];
  for (const c of down) {
    const again = known.some((k) => k.service === c.service);
    const why = c.oom ? 'falta de memoria' : `código ${c.exitCode}`;
    log.info(`preview pull request #${state.prNumber}: ${c.service} se cayó${again ? ' otra vez' : ', se vuelve a arrancar'} (${why})`);
    crashes.push({ ...c, at: now.toISOString(), again });
    if (!again)
      await startService(state.dir, c.service).catch((error) =>
        log.error(`preview pull request #${state.prNumber}: no se pudo volver a arrancar ${c.service}`, error),
      );
  }

  const rest = known.filter((k) => !crashes.some((c) => c.service === k.service));
  await patchPreview(state.prNumber, { crashed: [...rest, ...crashes] });
}
