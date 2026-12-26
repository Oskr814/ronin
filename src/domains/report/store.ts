import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import type { ProposalRequest, ProposalState } from './types.js';

// A proposal on its way: a file in ronin's data, which the API and the
// runner share. It holds what the person wrote, so it goes as soon as the
// page reads the answer, or a while later when nobody does.

export const REPORT_WORKER = 'domains/report/worker';

const KEPT_MS = 10 * 60_000;
const ID = /^[0-9a-f-]{36}$/;

interface Kept {
  login: string;
  request: ProposalRequest;
  result: ProposalState;
}

const root = () => config.reportsDir;
const fileOf = (id: string) => join(root(), `${id}.json`);

async function write(id: string, kept: Kept): Promise<void> {
  const draft = `${fileOf(id)}.new`;
  await writeFile(draft, JSON.stringify(kept), { mode: 0o600 });
  await rename(draft, fileOf(id));
}

export async function readKept(id: string): Promise<Kept | null> {
  if (!ID.test(id)) return null;

  return readFile(fileOf(id), 'utf8').then(
    (text) => JSON.parse(text) as Kept,
    () => null,
  );
}

async function sweep(now = Date.now()): Promise<void> {
  for (const name of await readdir(root())) {
    const at = await stat(join(root(), name)).catch(() => null);
    if (at && now - at.mtimeMs > KEPT_MS) await rm(join(root(), name), { force: true });
  }
}

// One at a time each person: a new one leaves the one before without its answer.
export async function keepRequest(login: string, request: ProposalRequest): Promise<string> {
  await mkdir(root(), { recursive: true, mode: 0o700 });
  await sweep();
  for (const name of await readdir(root())) {
    const id = name.replace(/\.json$/, '');
    if ((await readKept(id))?.login === login) await rm(fileOf(id), { force: true });
  }

  const id = randomUUID();
  await write(id, { login, request, result: { state: 'working' } });

  return id;
}

// Not when the person already left it: its file is gone.
export async function keepResult(id: string, result: ProposalState): Promise<void> {
  const kept = await readKept(id);
  if (kept) await write(id, { ...kept, result });
}

// The person's own, or none. Once it has ended, it's read once.
export async function takeResult(login: string, id: string): Promise<ProposalState> {
  const kept = await readKept(id);
  if (!kept || kept.login !== login) return { state: 'none' };
  if (kept.result.state !== 'working') await rm(fileOf(id), { force: true });

  return kept.result;
}
