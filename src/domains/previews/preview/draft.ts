import { dirname, join } from 'node:path';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { appStateDir } from '@domains/runtime/app.js';

// The manifest a PR's preview got to without coming up (#1442): the next one
// goes on from it instead of starting over. Only that PR's, next to its
// app's state, out of the agent's reach, and gone with its workshop: what
// ronin keeps for the repo is only what brought the app up (manifest-store.ts).

export interface ManifestDraft {
  text: string;
  reason: string;
  // What was tried, and how it ended, for the agent.
  tried: string[];
}

export interface DraftStore {
  read(): Promise<ManifestDraft | null>;
  write(draft: ManifestDraft): Promise<void>;
  drop(): Promise<void>;
}

// How many of the tries it keeps, the last ones.
const MAX_TRIED = 8;

const draftPath = async (dir: string) => join(await appStateDir(dir), 'manifest-draft.json');

function parseDraft(text: string): ManifestDraft | null {
  const { text: manifest, reason, tried } = JSON.parse(text) as Partial<ManifestDraft>;
  if (typeof manifest !== 'string' || typeof reason !== 'string' || !Array.isArray(tried)) return null;

  return { text: manifest, reason, tried: tried.filter((t) => typeof t === 'string') };
}

// Never throws: without a draft, the preview goes as it always did.
export function manifestDraft(dir: string): DraftStore {
  const failed = (what: string) => (error: unknown) => log.error(`preview: no se pudo ${what} el borrador del manifiesto`, error);

  return {
    async read() {
      try {
        return parseDraft(await host().fs.readFile(await draftPath(dir), 'utf8'));
      } catch {
        return null;
      }
    },
    async write(draft) {
      try {
        const path = await draftPath(dir);
        await host().fs.mkdir(dirname(path), { recursive: true });
        await host().fs.writeFile(path, JSON.stringify({ ...draft, tried: draft.tried.slice(-MAX_TRIED) }), { mode: 0o600 });
      } catch (error) {
        failed('guardar')(error);
      }
    },
    async drop() {
      await host()
        .fs.rm(await draftPath(dir), { force: true })
        .catch(failed('borrar'));
    },
  };
}
