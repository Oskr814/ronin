import type { MachineState } from '@platform/runners/protocol.js';
import { compareVersions, isVersion } from '@platform/version/releases.js';
import { askUpdate, readUpdates } from '@platform/version/updates.js';

// A runner goes to its central node's version (#1357), never to another nor
// back to an older one, where its machine lets it (scripts/updates.sh
// enable). It takes no more runs, ends the ones it has, and asks for it.

const AGAIN_MS = 10 * 60_000;

export interface Follow {
  // What the central node runs, as it says on each beat; `retry`, someone asked for it again.
  hear(version: string | undefined, retry?: boolean): void;
  // No more runs until it's on that version.
  holding(): boolean;
  going(): boolean;
  // Asks for the update once nothing runs here.
  tick(idle: boolean): void;
  state(): Pick<MachineState, 'version' | 'follows' | 'update'>;
}

export function follow(dir: string | null, running: string | null, now = Date.now): Follow {
  const mine = running && isVersion(running) ? running : null;
  let wanted: string | null = null;
  let retry = false;

  const behind = () => Boolean(mine && wanted && compareVersions(wanted, mine) > 0);
  const read = () => {
    const { oneClick, update } = readUpdates(dir, now());
    // Only the one it's after: how an older one ended says nothing now.
    const mineToTell = update && behind() && update.version === wanted && (update.state === 'going' || update.state === 'failed') ? update : null;

    return { oneClick, update: mineToTell };
  };
  const retryAt = (at: string) => Date.parse(at) + AGAIN_MS;

  return {
    hear(version, again = false) {
      wanted = version && isVersion(version) ? version : null;
      retry ||= again;
    },
    holding: () => behind() && read().oneClick,
    going: () => read().update?.state === 'going',
    tick(idle) {
      const { oneClick, update } = read();
      if (!idle || !oneClick || !behind() || update?.state === 'going') return;
      if (update && !retry && now() < retryAt(update.at)) return;

      retry = false;
      askUpdate(dir, wanted!, '', now());
    },
    state() {
      const { oneClick, update } = read();

      return {
        ...(mine ? { version: mine } : {}),
        follows: oneClick,
        ...(update
          ? {
              update: {
                state: update.state as 'going' | 'failed',
                reason: update.reason,
                bytes: update.bytes,
                total: update.total,
                startedAt: update.startedAt,
                retryAt: update.state === 'failed' ? new Date(retryAt(update.at)).toISOString() : null,
              },
            }
          : {}),
      };
    },
  };
}
