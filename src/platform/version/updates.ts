import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { isVersion } from './releases.js';

// Updating with one click (#1357): what the dashboard asks the machine's
// service for (scripts/updates.sh), and how it says it goes. They share only
// a folder: a request with the version, and a status the service writes.

const status = z.object({
  state: z.enum(['going', 'done', 'failed', 'canceled']),
  step: z.enum(['download', 'origin', 'backup', 'restart', 'runs']),
  reason: z.string(),
  // It didn't start, and the one there was is back.
  back: z.boolean(),
  // The image's signature; '', not there yet.
  origin: z.enum(['', 'checked', 'unchecked']),
  bytes: z.number(),
  total: z.number(),
  version: z.string().refine(isVersion),
  from: z.string(),
  by: z.string(),
  startedAt: z.string(),
  at: z.string(),
});

export type Update = z.infer<typeof status>;

// The service takes a request within a second or so; and while it works, its
// status is touched every 15 s.
const TAKEN_MS = 45_000;
const ALIVE_MS = 90_000;

const paths = (dir: string) => ({
  enabled: join(dir, 'enabled'),
  status: join(dir, 'status.json'),
  request: join(dir, 'inbox', 'request'),
  cancel: join(dir, 'inbox', 'cancel'),
});

const age = (file: string, now: number) => {
  const stat = statSync(file, { throwIfNoEntry: false });

  return stat ? now - stat.mtimeMs : null;
};

function readStatus(file: string, now: number): Update | null {
  try {
    const update = status.parse(JSON.parse(readFileSync(file, 'utf8')));
    if (update.state === 'going' && (age(file, now) ?? 0) > ALIVE_MS) return { ...update, state: 'failed', reason: 'interrupted' };

    return update;
  } catch {
    return null;
  }
}

function readRequest(file: string, now: number): Update | null {
  const waited = age(file, now);
  if (waited === null) return null;

  const [version = '', by = ''] = readFileSync(file, 'utf8').trim().split(' ');
  const at = new Date(now - waited).toISOString();
  const late = waited > TAKEN_MS;

  return {
    state: late ? 'failed' : 'going',
    step: 'download',
    reason: late ? 'service' : '',
    back: false,
    origin: '',
    bytes: 0,
    total: 0,
    version,
    from: '',
    by,
    startedAt: at,
    at,
  };
}

export interface Updates {
  // Someone turned it on, on the machine.
  oneClick: boolean;
  // The one going on, or how the last one ended.
  update: Update | null;
}

export function readUpdates(dir: string | null, now = Date.now()): Updates {
  if (!dir) return { oneClick: false, update: null };

  const at = paths(dir);

  return { oneClick: existsSync(at.enabled), update: readRequest(at.request, now) ?? readStatus(at.status, now) };
}

// Why not, or null once it's asked for.
export function askUpdate(dir: string | null, version: string, login: string, now = Date.now()): string | null {
  const { oneClick, update } = readUpdates(dir, now);
  if (!dir || !oneClick) return 'Actualizar con un clic no está habilitado en el servidor.';
  if (update?.state === 'going') return 'Ya hay una actualización en curso.';

  // Whole from the start: the service reads it as soon as it's there.
  const at = paths(dir);
  const draft = join(dir, '.request');
  rmSync(at.cancel, { force: true });
  writeFileSync(draft, `${version} ${login}\n`, { mode: 0o644 });
  renameSync(draft, at.request);

  return null;
}

export function cancelUpdate(dir: string | null): void {
  if (!dir || readUpdates(dir).update?.state !== 'going') return;

  // Not taken yet: it's as if it hadn't been asked for.
  const at = paths(dir);
  if (existsSync(at.request)) return rmSync(at.request, { force: true });

  writeFileSync(at.cancel, '', { mode: 0o644 });
}
