import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { manifestIn, parseAppManifest } from './manifest.js';

// The app a prototype in HTML has to look like (#931): its folder in the
// repo, and its design guide.

// The app's folder, from its manifest: where its DESIGN.md and its CSS are.
export async function appPathOf(dir: string, appName: string | null): Promise<string | null> {
  if (!appName) return null;
  try {
    const manifest = await manifestIn(dir, activeRepo());
    return manifest ? (parseAppManifest(manifest.raw).apps[appName]?.path ?? null) : null;
  } catch {
    return null;
  }
}

// Its DESIGN.md: in its folder, or at the repo's root. Null, it has none.
export async function designGuide(dir: string, appPath: string | null): Promise<string | null> {
  const folder = (appPath ?? '.').replace(/^\.\/?/, '').replace(/\/+$/, '');
  for (const path of [...(folder ? [`${folder}/DESIGN.md`] : []), 'DESIGN.md']) {
    if (
      await access(join(dir, path)).then(
        () => true,
        () => false,
      )
    )
      return path;
  }

  return null;
}
