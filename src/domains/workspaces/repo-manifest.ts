import { parseAppManifest } from '@domains/runtime/manifest.js';
import { revertTo, withVersion } from '@domains/runtime/manifest-store.js';
import type { StoredManifest } from '@platform/agents/repo-context.js';
import { SettingsError } from './settings.js';

// The manifest ronin keeps for a repo (#925), from Ajustes → Repos: what
// ronin learned, with its versions. A person edits it by hand only as an
// escape hatch; ronin's agent keeps it the rest of the time
// (previews/preview/repair.ts).
//
//   { appManifest: text, why? }   a new version, checked as a manifest
//   { appManifest: null }         takes it out, its history too
//   { appManifestRevert: at }     back to the earlier version made at `at`

type Change = { what: string; from: string; to: string };

// What a manual edit says when its author doesn't.
const MANUAL_WHY = 'Editado a mano en Ajustes';

// A manifest in Ajustes' log: its apps, not its text.
function manifestLabel(text: string | null): string {
  if (text === null) return 'ninguno';

  try {
    return `con ${Object.keys(parseAppManifest(text).apps).join(', ')}`;
  } catch {
    return 'uno que no se lee';
  }
}

export function applyManifestChange(raw: Record<string, unknown>, body: Record<string, unknown>, admin: string, changes: Change[]): void {
  const current = raw.appManifest as StoredManifest | undefined;
  const before = current?.text ?? null;

  if (body.appManifestRevert !== undefined) {
    if (typeof body.appManifestRevert !== 'string' || !current) throw new SettingsError('Falta la versión a la que volver.');
    try {
      raw.appManifest = revertTo(current, body.appManifestRevert, admin);
    } catch (error) {
      throw new SettingsError((error as Error).message);
    }
    const after = (raw.appManifest as StoredManifest).text;
    if (after !== before) changes.push({ what: 'manifiesto guardado en ronin · volver a una versión', from: manifestLabel(before), to: manifestLabel(after) });
    return;
  }

  if (body.appManifest === undefined) return;

  if (body.appManifest !== null && typeof body.appManifest !== 'string') throw new SettingsError('El manifiesto es el texto de un ronin.app.json.');
  if (body.why !== undefined && typeof body.why !== 'string') throw new SettingsError('El motivo es una línea de texto.');
  const text = typeof body.appManifest === 'string' && body.appManifest.trim() ? body.appManifest : null;
  if (text !== null) {
    try {
      parseAppManifest(text);
    } catch (error) {
      throw new SettingsError((error as Error).message);
    }
  }
  if (before === text) return;

  if (text === null) delete raw.appManifest;
  else {
    const why = (typeof body.why === 'string' ? body.why.trim().split('\n')[0] : '') || MANUAL_WHY;
    raw.appManifest = withVersion(current, { text, by: admin, at: new Date().toISOString(), why });
  }
  changes.push({ what: 'manifiesto guardado en ronin', from: manifestLabel(before), to: manifestLabel(text) });
}
