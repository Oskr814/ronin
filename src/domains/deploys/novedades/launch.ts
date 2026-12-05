import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import type { DeployRecord } from '../types.js';

// A release's entry in Novedades is written when it's published (#838), in
// a worker of its own (write-worker.ts): by the time its deploy ends, it's
// usually there, and its people hear of it at once. The tick writes what
// this missed (updatesToWrite), and a failed one's second try.
export function writeSoon(record: Pick<DeployRecord, 'repo' | 'tag' | 'prerelease'>): void {
  if (record.prerelease || !activeRepo().portal) return;

  try {
    launchWorker('domains/deploys/novedades/write-worker', { repo: record.repo, tag: record.tag });
  } catch (error) {
    log.error(`novedades: no se pudo empezar a escribir ${record.tag}; la escribe el tick`, error);
  }
}
