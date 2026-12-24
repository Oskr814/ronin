// What an installation of ronin reaches and how it works (#617): one set of
// settings instead of a mode. «personal» and «team» are presets, chosen at
// install (RONIN_PRESET, or RONIN_MODE as before), and each setting can be
// set on its own over its preset's.
//
// | Setting      | personal                  | team                          |
// |--------------|---------------------------|-------------------------------|
// | people       | one: the dev              | many, each with a login       |
// | ownAccount   | yes: the dev's (default)  | no: ronin's own account (App) |
// | takes        | only what's delegated     | everything ronin is given     |
// | webhooks     | no: nothing reaches here  | yes, on a public listener     |
// | probe        | yes, every 1 to 10 min    | yes, a safety net (#617)      |
// | previews     | on this machine           | on the tailnet                |

export type Preset = 'personal' | 'team';

export interface InstallSettings {
  preset: Preset;
  // Who uses it: one person (the dev, admin by default, who enters with
  // the link `local.sh open` gives) or a team, each with a login.
  people: 'one' | 'many';
  // Whether ronin's account on GitHub is a person's own (the dev's token):
  // what it writes goes as them and carries a signature, every work's
  // responsible is them, there's no auto-merge (they can't approve their
  // own pull request). Which credential it works with is each workspace's
  // (#1393): their token, or an App or an account of its own.
  ownAccount: boolean;
  // What it takes: only what was delegated from the dashboard, or also what
  // it's given on GitHub (orders in comments, other people's pull requests
  // to review, specs, explorations, the portal, deploys).
  takes: 'delegated' | 'everything';
  // How GitHub's changes reach it: webhooks, on a public listener, and the
  // probe of each repo (with webhooks, a safety net for a lost delivery).
  webhooks: boolean;
  probe: boolean;
  // Where a preview opens: on this machine (preview.localhost), or on the tailnet.
  previews: 'local' | 'tailnet';
}

export const PRESETS: Record<Preset, Omit<InstallSettings, 'preset'>> = {
  personal: { people: 'one', ownAccount: true, takes: 'delegated', webhooks: false, probe: true, previews: 'local' },
  team: { people: 'many', ownAccount: false, takes: 'everything', webhooks: true, probe: true, previews: 'tailnet' },
};

function choice<T extends string>(name: string, value: string | undefined, allowed: readonly T[]): T | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  if (!(allowed as readonly string[]).includes(v)) throw new Error(`${name} inválido: ${v} (vale ${allowed.join(' o ')})`);
  return v as T;
}

const yesNo = (name: string, value: string | undefined): boolean | undefined => {
  const v = choice(name, value, ['true', 'false', 'yes', 'no', '1', '0'] as const);
  return v === undefined ? undefined : ['true', 'yes', '1'].includes(v);
};

// From the environment: the preset (RONIN_PRESET; RONIN_MODE, its old
// name; team unset), and each setting over it.
export function settingsFrom(env: Record<string, string | undefined> = process.env): InstallSettings {
  const preset =
    choice('RONIN_PRESET', env.RONIN_PRESET, ['personal', 'team'] as const) ?? choice('RONIN_MODE', env.RONIN_MODE, ['personal', 'team'] as const) ?? 'team';
  const base = PRESETS[preset];
  return {
    preset,
    people: choice('RONIN_PEOPLE', env.RONIN_PEOPLE, ['one', 'many'] as const) ?? base.people,
    ownAccount: yesNo('RONIN_OWN_ACCOUNT', env.RONIN_OWN_ACCOUNT) ?? base.ownAccount,
    takes: choice('RONIN_TAKES', env.RONIN_TAKES, ['delegated', 'everything'] as const) ?? base.takes,
    webhooks: yesNo('RONIN_WEBHOOKS', env.RONIN_WEBHOOKS) ?? base.webhooks,
    probe: yesNo('RONIN_PROBE', env.RONIN_PROBE) ?? base.probe,
    previews: choice('RONIN_PREVIEWS', env.RONIN_PREVIEWS, ['local', 'tailnet'] as const) ?? base.previews,
  };
}
