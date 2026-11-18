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
