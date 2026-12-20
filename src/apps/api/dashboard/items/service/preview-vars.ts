import { createCommand } from '@platform/commands/store.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { can } from '@domains/access/team.js';
import { PERM_REFUSAL } from '@domains/access/visible.js';
import { launchPreviewWorker, previewWorkerBusy, readPreviewOf } from '@domains/previews/preview.js';
import { changePreviewVars, listPreviewVars, type PreviewVar, type VarsChange } from '@domains/runtime/preview-vars.js';
import { filledByRonin, reservedVar, VAR_NAME } from '@domains/runtime/app.js';
import { parseAppManifest, storedManifest } from '@domains/runtime/manifest.js';
import { rootBranchOf } from '../actions/branches.js';
import { NO_PR } from '../routes/shared.js';
import { itemContext } from '../service.js';
import type { Person } from './acts.js';

// The variables of a PR's preview (#1162), given from the dashboard: their
// names come back, their values never do.

export interface PreviewVarsView {
  vars: PreviewVar[];
  // Names the repository's .env.example mention, not given yet.
  suggested: string[];
  // Up (or coming up): a change starts it again.
  up: boolean;
}

const NOT_OPEN = 'Solo una preview de un pull request abierto lleva variables.';
const MAX_SUGGESTED = 60;
const MAX_EXAMPLES = 20;
const EXAMPLE = /(?:^|\/)\.env(?:\.[\w-]+)*\.(?:example|sample|template|dist)$/;

async function previewOfItem(person: Person, id: string) {
  const ctx = await itemContext(person.access, id);
  if (!ctx?.detail.pr) throw new DomainError(NO_PR.error, { status: 404 });
  if (!can(person.access, ctx.entry.productRepo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });
  if (ctx.detail.pr.state !== 'OPEN') throw new DomainError(NOT_OPEN, { status: 409 });

  return { entry: ctx.entry, pr: ctx.detail.pr.number, branch: ctx.detail.pr.headRefName };
}

export const namesIn = (example: string) => [...example.matchAll(/^[^\S\n]*(?:export[^\S\n]+)?([A-Za-z_][A-Za-z0-9_]*)[^\S\n]*=/gm)].map((match) => match[1]!);

// From ronin's clone, at the PR's branch, or the base while it isn't there.
async function exampleNames(entry: RepoEntry, branch: string | undefined): Promise<string[]> {
  const git = async (...args: string[]) =>
    (await host().exec('git', ['-C', entry.productRepoPath, ...args], { maxBuffer: 64 * 1024 * 1024, timeout: 30_000 })).stdout;
  for (const ref of [...(branch ? [branch] : []), rootBranchOf(entry)].map((name) => `refs/remotes/origin/${name}`)) {
    try {
      const files = (await git('ls-tree', '-r', '-z', '--name-only', '--full-tree', ref)).split('\0').filter((path) => EXAMPLE.test(path));
      const texts = await Promise.all(files.slice(0, MAX_EXAMPLES).map((path) => git('show', `${ref}:${path}`)));

      return [...new Set(texts.flatMap(namesIn))];
    } catch {
      // That branch isn't in the clone yet: the next one.
    }
  }

  return [];
}

// The ones the manifest fills in with a port or a URL of this preview.
function roninsNames(entry: RepoEntry): Set<string> {
  const raw = storedManifest(entry)?.raw;
  if (!raw) return new Set();

  try {
    const steps = Object.values(parseAppManifest(raw).apps).flatMap((app) => app.steps);
    const envs = steps.flatMap((step) => ('run' in step || 'start' in step ? Object.entries(step.env ?? {}) : []));

    return new Set(envs.filter(([, template]) => filledByRonin(template)).map(([name]) => name));
  } catch {
    return new Set();
  }
}

export async function previewVarsFor(person: Person, id: string): Promise<PreviewVarsView> {
  const { entry, pr, branch } = await previewOfItem(person, id);
  const ronins = roninsNames(entry);
  const [examples, read] = await Promise.all([
    exampleNames(entry, branch),
    withActiveRepo(entry, async () => ({ vars: await listPreviewVars(pr), up: await isUp(pr) })),
  ]);
  const given = new Set(read.vars.map((v) => v.name));
  const suggested = examples.filter((name) => VAR_NAME.test(name) && !reservedVar(name) && !ronins.has(name) && !given.has(name));

  return { ...read, suggested: suggested.slice(0, MAX_SUGGESTED) };
}

// Coming up counts: it may have read the ones before.
const isUp = async (pr: number) => (await readPreviewOf(pr))?.status === 'up' || (await previewWorkerBusy(pr));

export async function changePreviewVarsFor(
  person: Person,
  id: string,
  change: VarsChange & { restart: boolean },
): Promise<{ vars: PreviewVar[]; restarting: boolean }> {
  const { entry, pr } = await previewOfItem(person, id);
  const ronins = roninsNames(entry);
  const taken = change.set.find((v) => ronins.has(v.name));
  if (taken) throw new DomainError(`${taken.name} la pone ronin al levantar la aplicación: no se puede cambiar.`);

  const login = person.session.login;

  return withActiveRepo(entry, async () => {
    await changePreviewVars(pr, change, login);
    const up = change.restart && (await isUp(pr));
    if (up) await restart(entry.productRepo, pr, login);

    return { vars: await listPreviewVars(pr), restarting: up };
  });
}

// One per change, in order: each waits for the one before, and does nothing
// if that one already took the last values.
async function restart(repo: string, pr: number, login: string): Promise<void> {
  const { command } = await createCommand(getDb(), { repo, number: pr, kind: 'preview-vars', requestedBy: login });
  launchPreviewWorker({ repo, prNumber: pr, action: 'vars', command: command.id });
  log.info(`tablero: ${login} cambió las variables de la preview de ${repo}#${pr}, se reinicia (comando ${command.id})`);
}
