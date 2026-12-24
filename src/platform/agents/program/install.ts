import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { download, NoNetwork, WrongHash, type DownloadOptions } from './download.js';
import { isInstalled, type Place } from './pins.js';
import { clearState, lockInstall, saveState, type FailReason } from './state.js';

// Installs the program of an agent (#1381): downloaded, checked, unpacked
// aside and moved whole into its version's folder, so there's never half a
// program there. Root's: agents run it and can't change it. A run in
// progress keeps the version it started with; the one before stays, to go
// back to.

export const RETRY_MS = 5 * 60_000;
const SAVE_MS = 400;
// Room left on the disk after it.
const SPARE_BYTES = 200 * 1024 * 1024;

export type InstallEnd = 'installed' | 'failed' | 'cancelled' | 'busy';

export interface InstallOptions extends Partial<Pick<DownloadOptions, 'quietMs' | 'tries' | 'waitMs' | 'onData'>> {
  signal?: AbortSignal;
  // ronin's own, tried again on its own; a person's isn't.
  auto?: boolean;
  // Whoever asked says how it ended: the terminal.
  quiet?: boolean;
}

class DiskFull extends Error {}

export async function install(place: Place, opts: InstallOptions = {}): Promise<InstallEnd> {
  if (isInstalled(place)) return 'installed';

  const { signal = new AbortController().signal, auto = false, quiet = false, onData, ...pace } = opts;
  const { pin, dir } = place;
  const release = await lockInstall(place);
  if (!release) return 'busy';

  const startedAt = Date.now();
  const going = { got: 0, startedAt, dataAt: startedAt, auto };
  let step: 'installing' | 'checking' = 'installing';
  // One write after the other: the last one is the one that stays.
  let saving = Promise.resolve();
  const save = () => (saving = saving.then(() => saveState(place, { ...going, step })).catch(() => {}));
  const staging = join(dir, `.new-${randomBytes(4).toString('hex')}`);
  const beating = setInterval(() => void save(), SAVE_MS);

  try {
    await save();
    await dropLeftovers(dir);
    await requireRoom(place);
    await mkdir(staging, { mode: 0o755 });
    const archive = join(staging, 'package.tgz');
    await download(pin.build, archive, {
      ...pace,
      signal,
      onData: (got) => {
        going.got = got;
        going.dataAt = Date.now();
        onData?.(got);
      },
    });

    step = 'checking';
    const files = join(staging, 'files');
    await mkdir(files, { mode: 0o755 });
    await host().exec('tar', ['-xzf', archive, '-C', files, '--strip-components=1', '--no-same-owner']);
    await host().exec('chmod', ['-R', 'u=rwX,go=rX', files]);
    await requireRuns(join(files, pin.build.bin), pin.version, staging);
    signal.throwIfAborted();
    await rename(files, join(dir, pin.version));
    await dropOlder(dir, pin.version);
    if (!quiet) log.info(`${pin.name} ${pin.version} quedó instalado`);

    return 'installed';
  } catch (error) {
    if (signal.aborted) return 'cancelled';

    const { reason, why } = failureOf(error, place);
    if (!quiet || reason === 'other') log.error(`no se pudo instalar ${pin.name} ${pin.version} (${reason})`, error);
    clearInterval(beating);
    await saving;
    await saveState(place, { ...going, step: 'failed', why, ...(auto ? { retryAt: Date.now() + RETRY_MS } : {}) }).catch(() => {});

    return 'failed';
  } finally {
    clearInterval(beating);
    await saving;
    if (isInstalled(place) || signal.aborted) await clearState(place);
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    await release();
  }
}

function failureOf(error: unknown, place: Place): { reason: FailReason; why: string } {
  if (error instanceof NoNetwork) return { reason: 'network', why: `No hay conexión con ${new URL(place.pin.build.url).host}.` };
  if (error instanceof WrongHash) return { reason: 'hash', why: 'El archivo descargado no es el esperado y se descartó.' };
  if (error instanceof DiskFull || (error as NodeJS.ErrnoException).code === 'ENOSPC')
    return { reason: 'disk', why: `No queda espacio en el disco: hacen falta ${Math.ceil(needed(place) / 1e6)} MB libres.` };

  return { reason: 'other', why: 'El programa no arrancó en esta máquina. El log dice por qué.' };
}

const needed = ({ pin }: Place) => pin.build.bytes + pin.build.unpackedBytes + SPARE_BYTES;

async function requireRoom(place: Place): Promise<void> {
  const disk = await statfs(place.dir);
  if (disk.bavail * disk.bsize < needed(place)) throw new DiskFull('no queda espacio en el disco');
}

async function requireRuns(bin: string, version: string, home: string): Promise<void> {
  const { stdout } = await host().exec(bin, ['--version'], { timeout: 60_000, env: { PATH: process.env.PATH, HOME: home, DISABLE_AUTOUPDATER: '1' } });
  if (!stdout.includes(version)) throw new Error(`dice que es la versión ${stdout.trim().slice(0, 100)}`);
}

// What an install that was cut left: this one has the lock.
async function dropLeftovers(dir: string): Promise<void> {
  for (const name of await readdir(dir)) if (name.startsWith('.new-')) await rm(join(dir, name), { recursive: true, force: true });
}

// Only this version and the one before.
async function dropOlder(dir: string, current: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  const others = await Promise.all(
    entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== current)
      .map(async (e) => ({ path: join(dir, e.name), at: (await stat(join(dir, e.name))).ctimeMs })),
  );
  for (const { path } of others.sort((a, b) => b.at - a.at).slice(1)) await rm(path, { recursive: true, force: true });
}
