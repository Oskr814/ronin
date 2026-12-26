import type { Setup, StepKey } from '@apps/dashboard/src/lib/first-steps.js';
import type { SettingsView } from '@apps/dashboard/src/shell/hooks.js';
import type { Integrations, Workspaces } from '@apps/dashboard/src/pages/settings/model.js';

// The steps each integration's page is for (#1438).
const PAGE_STEPS: Record<string, StepKey[]> = {
  github: ['code', 'issues'],
  linear: ['issues'],
  jira: ['issues'],
  claude: ['agent'],
  codex: ['agent'],
};
const NONE: StepKey[] = [];

export const stepsOfPage = (view: SettingsView): StepKey[] => (view.workspace && view.integration ? (PAGE_STEPS[view.integration] ?? NONE) : NONE);

// Which workspace the tour is of: a workspace's page is of that one, and
// has nothing of it once it has worked; the rest of Ajustes, of the one
// Hoy says. The first one may have been created after Hoy was read.
export function setupOf(view: SettingsView, x: Integrations | undefined, list: Workspaces | undefined, first: Setup | null | undefined): Setup | null {
  if (view.workspace) {
    if (!x?.workspace || x.worked !== false) return null;

    return { workspace: x.workspace, repos: x.code?.repos ?? [], missing: x.missing };
  }
  if (!first || first.workspace) return first ?? null;

  const made = list?.workspaces[0];
  if (!made) return first;

  // One without repos says nothing is missing: nothing is connected yet.
  return { workspace: { slug: made.slug, name: made.name }, repos: made.repos, missing: made.ready === null ? first.missing : made.missing };
}
