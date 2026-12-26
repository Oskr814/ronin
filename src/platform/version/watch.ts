import { log } from '@platform/logger.js';
import { compareVersions, isVersion, readReleases, type Release } from './releases.js';

// Whether there's a newer version (#1357): asked every hour and when an
// admin asks for it. Kept in the API's process: it restarts with each
// update, and asks again then.

// One request each time, of the 60 an hour GitHub gives without credentials.
const HOUR = 60 * 60_000;

interface Known {
  releases: Release[];
  checkedAt: string | null;
  // The last time it asked, nobody answered: what's known is from before.
  failed: boolean;
}

let known: Known = { releases: [], checkedAt: null, failed: false };
let asking: Promise<void> | null = null;

export const knownReleases = (): Known => known;

// Two at once are the same one.
export function checkReleases(read: () => Promise<Release[]> = readReleases): Promise<void> {
  asking ??= read()
    .then((releases) => {
      known = { releases, checkedAt: new Date().toISOString(), failed: false };
    })
    .catch((error: Error) => {
      known = { ...known, failed: true };
      log.info(`versiones: no se pudo ver si hay una nueva: ${error.message}`);
    })
    .finally(() => {
      asking = null;
    });

  return asking;
}

export function watchReleases(read?: () => Promise<Release[]>): () => void {
  let timer: NodeJS.Timeout;
  let stopped = false;
  const round = async () => {
    await checkReleases(read);
    if (stopped) return;

    timer = setTimeout(() => void round(), HOUR);
    timer.unref();
  };
  void round();

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export interface VersionView {
  // The published one it runs; null, an image built on the machine.
  installed: string | null;
  // The newer ones, the newest first: updating goes straight to the first.
  pending: Release[];
  // The last one published, whatever runs.
  latest: string | null;
  checkedAt: string | null;
  failed: boolean;
}

export function versionView(running: string | null, { releases, checkedAt, failed }: Known = known): VersionView {
  const installed = running && isVersion(running) ? running : null;
  const pending = installed ? releases.filter((r) => compareVersions(r.version, installed) > 0) : [];

  return { installed, pending, latest: releases[0]?.version ?? null, checkedAt, failed };
}
