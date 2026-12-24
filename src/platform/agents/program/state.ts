import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isInstalled, npmPage, type Place } from './pins.js';

// How an install goes, in a file next to the program: the API, the runner
// and the terminal are different processes, and a runner on another machine
// has no database.

export type FailReason = 'network' | 'disk' | 'hash' | 'other';

interface Saved {
  version: string;
  step: 'installing' | 'checking' | 'failed';
  got: number;
  startedAt: number;
  // When its last data came.
  dataAt: number;
  // Written again while it goes on: one that stopped being, stopped.
  at: number;
  // ronin started it, not a person.
  auto: boolean;
  why?: string;
  retryAt?: number;
}

export interface ProgramStatus {
  kind: string;
  name: string;
  version: string;
  page: string;
  bytes: number;
  step: 'missing' | 'installing' | 'checking' | 'failed' | 'installed';
  got: number;
  // How long it has gone on, and how long without data.
  elapsedMs: number;
  quietMs: number;
  auto: boolean;
  why: string | null;
  // When ronin tries again on its own.
  retryAt: string | null;
}

const BEAT_MS = 5_000;
export const DEAD_MS = 30_000;

const stateFile = (place: Place) => join(place.dir, 'state.json');
const lockFile = (place: Place) => join(place.dir, 'lock');

export async function saveState(place: Place, saved: Omit<Saved, 'version' | 'at'>, now = Date.now()): Promise<void> {
  const file = stateFile(place);
  const draft = `${file}.${randomBytes(4).toString('hex')}`;
  await writeFile(draft, JSON.stringify({ ...saved, version: place.pin.version, at: now } satisfies Saved));
  await rename(draft, file);
}

export const clearState = (place: Place) => rm(stateFile(place), { force: true });

async function readState(place: Place, now: number): Promise<Saved | null> {
  try {
    const saved = JSON.parse(await readFile(stateFile(place), 'utf8')) as Saved;
    // Another version's says nothing of this one.
    if (saved.version !== place.pin.version) return null;

    return saved.step !== 'failed' && now - saved.at > DEAD_MS ? null : saved;
  } catch {
    return null;
  }
}

export async function programStatus(kind: string, place: Place, now = Date.now()): Promise<ProgramStatus> {
  const { name, version, build } = place.pin;
  const saved = isInstalled(place) ? null : await readState(place, now);
  const going = saved !== null && saved.step !== 'failed';

  return {
    kind,
    name,
    version,
    page: npmPage(place.pin),
    bytes: build.bytes,
    step: isInstalled(place) ? 'installed' : (saved?.step ?? 'missing'),
    got: saved?.got ?? 0,
    elapsedMs: going ? Math.max(0, now - saved.startedAt) : 0,
    quietMs: going ? Math.max(0, now - saved.dataAt) : 0,
    auto: saved?.auto ?? false,
    why: saved?.why ?? null,
    retryAt: saved?.retryAt ? new Date(saved.retryAt).toISOString() : null,
  };
}

// One install at a time, whatever process it's in: null while another has
// it. By its file's time and not its process: the API, the runner and the
// terminal don't all see each other's processes.
export async function lockInstall(place: Place): Promise<(() => Promise<void>) | null> {
  await mkdir(place.dir, { recursive: true, mode: 0o755 });
  const file = lockFile(place);
  const take = async () => {
    try {
      await (await open(file, 'wx')).close();
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      return false;
    }
  };

  if (!(await take())) {
    const beat = await stat(file).catch(() => null);
    if (beat && Date.now() - beat.mtimeMs < DEAD_MS) return null;

    // Moved aside first: of two that find it dead, one gets it.
    const aside = `${file}.${randomBytes(4).toString('hex')}`;
    await rename(file, aside).catch(() => {});
    await rm(aside, { force: true });
    if (!(await take())) return null;
  }

  const beating = setInterval(() => void utimes(file, new Date(), new Date()).catch(() => {}), BEAT_MS);
  beating.unref();

  return async () => {
    clearInterval(beating);
    await rm(file, { force: true });
  };
}
