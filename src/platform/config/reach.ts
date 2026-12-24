import { config } from './config.js';
import { PRESETS, type InstallSettings } from './install.js';

// What the installation reaches and how it works (#617): config.install.
// Without it (a config stood in for), or when config.mode no longer says its
// preset, the preset's settings.
export function install(): InstallSettings {
  const c = config as { install?: InstallSettings; mode?: string };
  if (c.install && c.install.preset === (c.mode ?? c.install.preset)) return c.install;
  const preset = c.mode === 'personal' ? 'personal' : 'team';
  return { preset, ...PRESETS[preset] };
}

// Whether a GitHub account is the person's of a personal installation
// (#1393): with their own token ronin is them; with a GitHub App or an
// account of its own, it isn't. Unknown who they are, it's them, as before.
export function isOwner(login: string | null | undefined): boolean {
  if (install().people !== 'one') return false;

  return !config.ownerLogin || (login ?? '').toLowerCase() === config.ownerLogin.toLowerCase();
}
