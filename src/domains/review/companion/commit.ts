import { markWorkshopChanges, workshopChanges } from '@platform/agents/workshop.js';
import { headSha, type LiveCheckout } from '@platform/git/live-checkout.js';
import { commitChange, CommitRefused } from '@platform/git/workshop-commits.js';
import { log } from '@platform/logger.js';

// What a change asked of ronin leaves in a PR's workshop (#898, part 6):
// one commit, not pushed, of what the agent wrote. The companion's changes
// and the chat's in Cambiar (#1079) make it the same way.

// What the agent may run besides `ronin-act`, as its clone's sealed user:
// the tools a repository builds and checks itself with, for the tests of
// what it changed and for what a refused commit asks (a package of the
// monorepo built before the linter reads its types). The same user's runs of ronin run anything, sealed as this. What
// goes in the commit is still what it wrote with Edit and Write, and deleted
// with `git rm`: what these commands leave (a build, a store) stays out.
export const BUILD_COMMANDS = [
  'pnpm',
  'npm',
  'npx',
  'yarn',
  'bun',
  'make',
  'bundle',
  'uv',
  'poetry',
  'go',
  'cargo',
  'mvn',
  'gradle',
  './gradlew',
  'composer',
  // The interpreters and test runners a repository calls by their name (#1146):
  // no more than `npx` or `make` already run, and as the same sealed user.
  'node',
  'deno',
  'python',
  'python3',
  'pytest',
  'php',
  'phpunit',
  'vendor/bin/phpunit',
  './vendor/bin/phpunit',
  'ruby',
  'rake',
  'rails',
  'bin/rails',
  './bin/rails',
  'rspec',
  'dotnet',
];

// How many times the agent gets what a refused commit's hooks printed, to
// fix it, before the change fails.
export const HOOK_RETRIES = 2;

export interface Asked {
  // The files the agent wrote, with more as it fixes what the hooks refuse.
  edited: Set<string>;
  subject: string;
  body: string;
  branch: string;
  // For the log: whose change it is.
  label: string;
  // The agent again, with what the hooks printed: whether it fixed it.
  fix(output: string): Promise<{ ok: boolean }>;
}

// The commit, or null when the agent wrote nothing.
export async function commitAsked(checkout: LiveCheckout, asked: Asked): Promise<{ sha: string; files: string[] } | null> {
  // A commit the repository's hooks refuse goes back to the agent with
  // what they printed, as a person would read it, and is tried again.
  for (let attempt = 0; ; attempt++) {
    try {
      return await commitChange(checkout, { paths: [...asked.edited], subject: asked.subject, body: asked.body, branch: asked.branch });
    } catch (error) {
      if (!(error instanceof CommitRefused) || attempt >= HOOK_RETRIES) throw error;

      log.info(`${asked.label}: el hook rechazó el commit (${error.message}); el agente lo corrige`);
      const fixed = await asked.fix(error.output);
      if (!fixed.ok) throw error;
    }
  }
}

// The workshop says it has changes from the first one until they're sent,
// discarded or kept apart: nothing brings it back to origin meanwhile.
export async function markChanges(checkout: LiveCheckout, marks: { owner: string; pr: number }): Promise<void> {
  if (!(await workshopChanges(checkout.dir))) await markWorkshopChanges(checkout.dir, { ...marks, base: await headSha(checkout) });
}

// No changes left: the workshop is free for ronin's runs again.
export async function settleChanges(checkout: LiveCheckout): Promise<void> {
  const marks = await workshopChanges(checkout.dir);
  if (marks && (await headSha(checkout)) === marks.base) await markWorkshopChanges(checkout.dir, null);
}
