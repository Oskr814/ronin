import { PRIORITY } from '@platform/workers/priority.js';
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { concurrencyFor } from '@platform/config/config.js';
import { loadRepos } from '@platform/config/repos.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { withSlots } from '@platform/locks/locks.js';
import { log } from '@platform/logger.js';

// The turns of the CI jobs ronin runs (#474). Each job of the CI runner
// (docker/ci-runner) asks for one before it starts: <id>.want in this
// folder, with its repo. ronin marks it <id>.seen, waits for one of the
// repo's slots like any of its tasks, at the lowest priority (a failed CI
// job is only sent again), and writes <id>.go; the job's end writes
// <id>.done and the slot goes back. The folder is all the runner shares
// with ronin: its jobs run the repo's code.

export const CI_PRIORITY = PRIORITY.ci;
const SCAN_MS = 3000;
// A job that never says it ended (its runner died) gives its slot back.
const MAX_HOLD_MS = 8 * 3_600_000;
const STALE_MS = 24 * 3_600_000;

export const ciTurnsDir = (): string => resolve(process.env.CI_TURNS_DIR || 'ci-turns');

interface Want {
  repo?: string;
  run?: string;
  job?: string;
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

async function forget(dir: string, id: string): Promise<void> {
  await Promise.all(['want', 'seen', 'go', 'done'].map((ext) => rm(join(dir, `${id}.${ext}`), { force: true })));
}

// Its turn: a slot of its repo while the job runs. A repo ronin doesn't
// know goes ahead without one. Whether it's over: the job ended, or gave up
// on its turn, or never said it ended; not when it went ahead without one.
export async function holdTurn(dir: string, id: string, maxHoldMs = MAX_HOLD_MS): Promise<boolean> {
  const want = JSON.parse(await readFile(join(dir, `${id}.want`), 'utf8')) as Want;
  await writeFile(join(dir, `${id}.seen`), '');
  const go = () => writeFile(join(dir, `${id}.go`), '');
  const entry = (await loadRepos()).find((r) => r.productRepo.toLowerCase() === want.repo?.toLowerCase());
  if (!entry) {
    log.info(`ci: un job de ${want.repo ?? 'un repositorio sin nombre'}, que no está en repos.json, sigue sin turno`);
    await go();
    return false;
  }
  const label = `CI de ${entry.productRepo}${want.job ? `: ${want.job}` : ''}`;
  await withActiveRepo(entry, () =>
    withSlots(
      'ci',
      concurrencyFor(),
      {},
      async () => {
        await go();
        log.info(`ci: turno para ${label}`);
        const until = Date.now() + maxHoldMs;
        while (Date.now() < until && !(await exists(join(dir, `${id}.done`))) && (await exists(join(dir, `${id}.want`)))) await sleep(SCAN_MS);
      },
      label,
      CI_PRIORITY,
    ),
  );
  return true;
}

// Watches the folder from the runner (apps/api/jobs/main.ts) until stopped.
export function watchCiTurns(dir = ciTurnsDir()): () => void {
  const active = new Set<string>();
  const scan = async () => {
    const names = await readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
      if (!name.endsWith('.want')) continue;
      const id = name.slice(0, -'.want'.length);
      const age =
        Date.now() -
        (await stat(join(dir, name)).then(
          (s) => s.mtimeMs,
          () => Date.now(),
        ));
      if (names.includes(`${id}.done`) || age > STALE_MS) {
        await forget(dir, id);
        active.delete(id);
        continue;
      }
      if (active.has(id)) continue;
      active.add(id);
      void holdTurn(dir, id)
        .then(async (over) => {
          if (!over) return;
          await forget(dir, id);
          active.delete(id);
        })
        .catch((error) => {
          log.error(`ci: no se pudo dar turno a ${id}`, error);
          active.delete(id);
        });
    }
  };
  void scan();
  const timer = setInterval(() => void scan().catch((error) => log.error('ci: no se pudieron leer los turnos', error)), SCAN_MS);
  return () => clearInterval(timer);
}
