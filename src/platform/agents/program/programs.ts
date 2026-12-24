import { log } from '@platform/logger.js';
import { install, type InstallEnd } from './install.js';
import { isInstalled, placeOf, programKinds } from './pins.js';
import { programStatus, type ProgramStatus } from './state.js';

// What the rest of ronin asks about the agents' programs (#1381).

// The program an agent lacks here, by its name; null when it can run.
export function missingProgram(kind: string): string | null {
  const place = placeOf(kind);

  return place && !isInstalled(place) ? place.pin.name : null;
}

const STEP_MS = 15 * 60_000;

// When to look again at what waits for a program: when its install is tried
// again, or by quarters of an hour, so what waits isn't written on every
// pass. What waits goes on before that, as soon as it's installed.
export async function programRetryAt(kind: string, now = new Date()): Promise<Date> {
  const retryAt = (await statusOf(kind))?.retryAt;
  if (retryAt && Date.parse(retryAt) > now.getTime()) return new Date(retryAt);

  return new Date((Math.floor(now.getTime() / STEP_MS) + 1) * STEP_MS);
}

export async function programsStatus(): Promise<ProgramStatus[]> {
  const all = programKinds().map(async (kind) => {
    const place = placeOf(kind);
    return place ? programStatus(kind, place) : null;
  });

  return (await Promise.all(all)).filter((s) => s !== null);
}

export async function statusOf(kind: string): Promise<ProgramStatus | null> {
  const place = placeOf(kind);

  return place ? programStatus(kind, place) : null;
}

// The ones going in this process, to cancel them.
const going = new Map<string, AbortController>();

// A person's: it goes on by itself, and its state says how. `auto`: with an
// account that uses it, one that fails is tried again on its own.
export async function startInstall(kind: string, opts: { auto?: boolean; onEnd?: (end: InstallEnd) => unknown } = {}): Promise<void> {
  const place = placeOf(kind);
  if (!place || going.has(kind)) return;

  const stop = new AbortController();
  going.set(kind, stop);
  void install(place, { signal: stop.signal, auto: opts.auto })
    .then(opts.onEnd)
    .catch((error) => log.error(`no se pudo instalar ${place.pin.name}`, error))
    .finally(() => going.delete(kind));
}

export const cancelInstall = (kind: string): void => going.get(kind)?.abort();

const CHECK_MS = 30_000;

// Installs what's used and missing, now and while the process lives: a new
// version of ronin brings another version of the agent. `used` says which
// agents have an account; one that failed waits for its time, or for `check`
// with `now`.
export interface Keeper {
  check: (now?: boolean) => Promise<void>;
  stop: () => void;
}

export function keepPrograms(used: () => Promise<string[]>, onInstalled: (kind: string) => Promise<void> | void = () => {}): Keeper {
  const stop = new AbortController();
  let busy = false;

  const keep = async (kind: string, now: boolean) => {
    const place = placeOf(kind)!;
    const { retryAt } = await programStatus(kind, place);
    if (!now && retryAt && Date.parse(retryAt) > Date.now()) return;
    if ((await install(place, { auto: true, signal: stop.signal })) === 'installed') await onInstalled(kind);
  };

  const check = async (now = false) => {
    if (busy) return;

    busy = true;
    try {
      // Without asking who uses them while they're all here.
      const missing = programKinds().filter((kind) => missingProgram(kind));
      const wanted = missing.length ? await used() : [];
      // At once: one that's slow, or fails, doesn't hold the other.
      await Promise.all(missing.filter((k) => wanted.includes(k)).map((kind) => keep(kind, now)));
    } catch (error) {
      log.error('no se pudieron revisar los programas de los agentes', error);
    } finally {
      busy = false;
    }
  };

  void check();
  const timer = setInterval(() => void check(), CHECK_MS);

  return {
    check,
    stop: () => {
      clearInterval(timer);
      stop.abort();
    },
  };
}
