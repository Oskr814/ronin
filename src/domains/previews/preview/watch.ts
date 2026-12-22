import { log } from '@platform/logger.js';
import { crashedServices, startService, type CrashedService } from '@domains/runtime/app.js';
import type { PreviewCrash, PreviewState } from '../types.js';
import { patchPreview } from './state.js';

type Watched = Pick<PreviewState, 'prNumber' | 'dir' | 'crashed'>;

// What changed since the last look: the services down that nothing was done
// about yet, and the ones left down that are up again (someone restarted
// the app). One that went down again after ronin started it stays as it is.
export async function servicesChanged(state: Watched): Promise<{ down: CrashedService[]; back: string[] } | null> {
  const settled = (state.crashed ?? []).filter((k) => k.again).map((k) => k.service);
  const all = await crashedServices(state.dir);
  const down = all.filter((c) => !settled.includes(c.service));
  const back = settled.filter((service) => !all.some((c) => c.service === service));

  return down.length || back.length ? { down, back } : null;
}

// A service of a preview up that goes down after its URL was handed over:
// its page still opens, and nothing works. The sweep starts it again, once;
// if it goes down again, the preview says so, and why. The caller holds the
// preview's lock.
export async function watchServices(state: Watched, now = new Date()): Promise<void> {
  const changed = await servicesChanged(state);
  if (!changed) return;

  const known = (state.crashed ?? []).filter((k) => !changed.back.includes(k.service));

  const crashes: PreviewCrash[] = [];
  for (const c of changed.down) {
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
  const crashed = [...rest, ...crashes];
  await patchPreview(state.prNumber, crashed.length ? { crashed } : {}, crashed.length ? [] : ['crashed']);
}
