import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { removeWorktreeDir } from '@platform/git/worktree.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { commandTask } from './prompts.js';
import type { CommentKind, PrHead } from '@platform/github/github.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { log } from '@platform/logger.js';
import { worktreeLock } from '@platform/workers/worktree-lock.js';
import { host } from '@platform/host/host.js';
import { agentUsersOn, releaseCheckout } from '@platform/agents/agent-user.js';
import { agentCheckout, executeAction, rootCheckout, type RunCheckout } from '@platform/actions/executors.js';
import { ActionRefused } from '@platform/actions/catalog.js';
import { leasedCloneAt } from '@platform/git/worktree.js';

// `/resolve-conflicts` on a PR: ronin merges the PR's base into its branch —
// the same commit GitHub's "Update branch" makes, never a rebase, so nobody's
// history is rewritten and nothing is force-pushed — and has an agent
// resolve whatever git couldn't. The merge, the checks on the agent's work,
// the commit and the push are all done here, by code; the agent only edits
// the conflicted files. In the image (#257) all of it happens in a clone of
// the agent's user: git runs there as that user (never as root in a
// checkout the agent controls), and the merge commit goes up the way
// git.push takes it, in fast-forward.

export interface ConflictsWorkerRequest {
  repo: string;
  prNumber: number;
  // The /resolve-conflicts comment, to answer in its own place; or the
  // command asked from the tablero (#446), to answer there.
  comment?: { id: number; kind: CommentKind };
  command?: string;
}

export function launchConflictsWorker(request: ConflictsWorkerRequest): void {
  const pid = launchWorker('domains/commands/conflicts-worker', request);
  log.info(`conflictos: worker lanzado para el pull request #${request.prNumber} (${pid ? `pid ${pid}` : 'en la cola del runner'})`);
}

// Its own directory name, so sweepOrphanedWorktrees (ronin-<n>-…) never
// touches it, and a fix-comments-external on the same branch can't collide
// with it.
export function conflictsDirFor(prNumber: number): string {
  return join(activeRepo().worktreeBasePath, `conflicts-pr-${prNumber}`);
}

// One worker per PR at a time: two would merge and push over each other.
const lock = (prNumber: number) => worktreeLock(`conflicts-pr-${prNumber}`);

export function acquireConflictsLock(prNumber: number): Promise<boolean> {
  return lock(prNumber).acquire();
}

export function releaseConflictsLock(prNumber: number): Promise<void> {
  return lock(prNumber).release();
}

export interface AgentResolution {
  resuelto: boolean;
  // One line per conflicted file: what each side changed and what was kept.
  archivos: string[];
  // Choices a human should look at before merging.
  revisar: string[];
  // What was run to check the result, and how it went.
  verificacion: string;
  error?: string;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()) : [];
}

export function parseAgentResolution(raw: string): AgentResolution {
  const data = JSON.parse(raw) as Record<string, unknown>;
  const error = typeof data.error === 'string' && data.error.trim() ? data.error.trim() : undefined;
  return {
    resuelto: data.resuelto === true && !error,
    archivos: strings(data.archivos),
    revisar: strings(data.revisar),
    verificacion: typeof data.verificacion === 'string' ? data.verificacion.trim() : '',
    ...(error ? { error } : {}),
  };
}

export type ConflictsOutcome =
  | { kind: 'up-to-date'; base: string }
  | { kind: 'merged-clean'; base: string; sha: string }
  | { kind: 'resolved'; base: string; sha: string; files: string[]; resolution: AgentResolution }
  | { kind: 'unresolved'; base: string; files: string[]; reason: string; resolution?: AgentResolution }
  | { kind: 'branch-moved'; base: string };

async function gitOk(co: RunCheckout, args: string[]): Promise<boolean> {
  return co.git(args).then(
    () => true,
    () => false,
  );
}

async function unmergedFiles(co: RunCheckout): Promise<string[]> {
  return (await co.git(['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);
}

// What has to be true before the merge commit is made — checked by code, not
// taken from the agent's word. Returns why not, or null when it can go.
export async function mergeNotReady(co: RunCheckout, files: string[]): Promise<string | null> {
  const dir = co.dir;
  if (!(await gitOk(co, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']))) return 'el merge ya no está en curso en el checkout';
  const left = await unmergedFiles(co);
  if (left.length > 0) return `quedaron archivos sin resolver: ${left.join(', ')}`;
  const markers = await Promise.all(
    files.map(async (f) => {
      const path = join(dir, f);
      if (!(await host().fs.exists(path))) return null;
      return /^(<{7}|>{7})( |$)|^={7}$/m.test(await host().fs.readFile(path, 'utf8')) ? f : null;
    }),
  );
  const withMarkers = markers.filter((f): f is string => f !== null);
  if (withMarkers.length > 0) return `quedaron marcas de conflicto en ${withMarkers.join(', ')}`;
  if ((await co.git(['diff', '--name-only'])) !== '') return 'quedaron cambios sin agregar al merge';
  return null;
}

// In the image, a clone of a user of its own for as long as the checkout
// lives: the agent that resolves the conflicts runs in it as that user.
async function prepareCheckout(dir: string, head: string, base: string, prNumber: number): Promise<RunCheckout> {
  const repoPath = activeRepo().productRepoPath;
  await host().exec('git', ['fetch', 'origin', head, base], { cwd: repoPath });
  if (agentUsersOn()) {
    const user = await leasedCloneAt(dir, `origin/${head}`, `conflictos pull request #${prNumber}`);
    return agentCheckout(dir, repoPath, user);
  }
  if (await host().fs.exists(dir)) await removeWorktreeDir(dir, 'resolveConflicts');
  await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
  // Detached, like ensureTrustedFixWorktree: the branch is often checked out
  // in the primary worktree by whoever is working on it.
  await host().exec('git', ['worktree', 'add', '--detach', dir, `origin/${head}`], { cwd: repoPath });
  return rootCheckout(dir, repoPath);
}

// Never forced: what git.push does in fast-forward (actions/executors.ts),
// leased on the commit the branch had when this started. If someone pushed
// to it meanwhile, nothing goes up and they're asked to run the command
// again.
async function push(co: RunCheckout, head: string, startSha: string): Promise<boolean> {
  try {
    await executeAction({ headRef: head, startSha, push: { mode: 'fast-forward' }, threads: [], triggers: [], allowed: ['git.push'] }, co, {
      name: 'git.push',
      input: {},
    });
    return true;
  } catch (error) {
    if (error instanceof ActionRefused && /alguien subió/.test(error.message)) return false;
    throw error;
  }
}

export async function resolveConflicts(prNumber: number, pr: PrHead): Promise<ConflictsOutcome> {
  const base = pr.baseRefName;
  const head = pr.headRefName;
  const dir = conflictsDirFor(prNumber);
  const agents = agentUsersOn();
  const co = await prepareCheckout(dir, head, base, prNumber);
  try {
    const startSha = await co.git(['rev-parse', 'HEAD']);
    if (await gitOk(co, ['merge-base', '--is-ancestor', `origin/${base}`, 'HEAD'])) return { kind: 'up-to-date', base };

    const message = `Merge branch '${base}' into ${head}`;
    // --no-verify: the product repo's commit hooks (lint-staged and the like)
    // would check every file the base brings in, which is already reviewed
    // code, with tools this host may not have (dotnet csharpier on #849).
    if (await gitOk(co, ['merge', '--no-ff', '--no-edit', '--no-verify', '-m', message, `origin/${base}`])) {
      if (!(await push(co, head, startSha))) return { kind: 'branch-moved', base };
      return { kind: 'merged-clean', base, sha: await co.git(['rev-parse', 'HEAD']) };
    }

    const files = await unmergedFiles(co);
    if (files.length === 0) throw new Error(`git merge origin/${base} falló sin dejar conflictos`);

    const outDir = join(activeRepo().worktreeBasePath, `.conflicts-pr-${prNumber}-out`);
    await host().fs.mkdir(outDir, { recursive: true });
    const outputPath = join(outDir, 'result.json');
    await host().fs.rm(outputPath, { force: true });
    await runAgentTask(
      commandTask({
        type: 'resolve-conflicts',
        prNumber,
        checkoutDir: dir,
        outputPath,
        headRefName: head,
        baseRefName: base,
        title: pr.title,
        body: pr.body,
        conflictedFiles: files,
      }),
    );

    let resolution: AgentResolution;
    try {
      resolution = parseAgentResolution(await host().fs.readFile(outputPath, 'utf8'));
    } catch {
      return { kind: 'unresolved', base, files, reason: 'el agente no dejó su resultado' };
    } finally {
      await host().fs.rm(outDir, { recursive: true, force: true });
    }
    if (!resolution.resuelto) return { kind: 'unresolved', base, files, reason: resolution.error ?? 'el agente no pudo resolverlos', resolution };

    const notReady = await mergeNotReady(co, files);
    if (notReady) return { kind: 'unresolved', base, files, reason: notReady, resolution };

    await co.git(['commit', '--no-edit', '--no-verify', '-m', message]);
    if (!(await push(co, head, startSha))) return { kind: 'branch-moved', base };
    return { kind: 'resolved', base, sha: await co.git(['rev-parse', 'HEAD']), files, resolution };
  } finally {
    await (
      agents
        ? host()
            .fs.rm(dir, { recursive: true, force: true })
            .then(() => releaseCheckout(dir))
        : removeWorktreeDir(dir, 'resolveConflicts')
    ).catch((error) => log.error(`conflictos pull request #${prNumber}: no se pudo borrar el checkout`, error));
  }
}

function bullets(lines: string[]): string {
  return lines.map((l) => `- ${l}`).join('\n');
}

export function renderConflictsStarting(base: string): string {
  return `🔀 Traigo \`${base}\` a este pull request y resuelvo los conflictos. Te aviso aquí cuando termine.`;
}

export function renderConflictsOutcome(outcome: ConflictsOutcome, login: string): string {
  const base = `\`${outcome.base}\``;
  switch (outcome.kind) {
    case 'up-to-date':
      return `Este pull request ya tiene todo lo de ${base}: no hay conflictos que resolver.`;
    case 'merged-clean':
      return `✅ Traje ${base} al pull request (${outcome.sha.slice(0, 7)}). No había conflictos que git no pudiera resolver solo.`;
    case 'branch-moved':
      return `⚠️ La rama del pull request recibió commits mientras resolvía los conflictos, así que no subí nada. Vuelve a pedirlo con \`@${login} /resolve-conflicts\`.`;
    case 'unresolved': {
      const parts = [
        `⚠️ No pude resolver los conflictos con ${base}: ${outcome.reason}. No subí nada.`,
        `Archivos en conflicto:\n${bullets(outcome.files.map((f) => `\`${f}\``))}`,
      ];
      if (outcome.resolution?.revisar.length) parts.push(`Lo que vi:\n${bullets(outcome.resolution.revisar)}`);
      return parts.join('\n\n');
    }
    case 'resolved': {
      // The result first, then only what someone has to look at; how each
      // file ended up, folded: the diff of the merge has it (#678).
      const r = outcome.resolution;
      const files = r.archivos.length ? r.archivos : outcome.files.map((f) => `\`${f}\``);
      const parts = [
        `✅ Resolví los conflictos con ${base} y subí el merge (${outcome.sha.slice(0, 7)}).${r.verificacion ? ` ${sentence(r.verificacion)}` : ''}`,
      ];
      if (r.revisar.length) parts.push(`**Para revisar antes de mergear**\n${bullets(r.revisar)}`);
      parts.push(`<details><summary>Cómo quedó cada archivo (${files.length})</summary>\n\n${bullets(files)}\n\n</details>`);
      return parts.join('\n\n');
    }
  }
}

// A line that ends as a sentence, to follow another.
const sentence = (text: string) => {
  const line = text.trim().replace(/\s+/g, ' ');
  const first = line.charAt(0).toUpperCase() + line.slice(1);
  return /[.!?]$/.test(first) ? first : `${first}.`;
};

export function renderConflictsFailed(error: Error): string {
  return `❌ No pude resolver los conflictos: ${error.message.split('\n')[0].slice(0, 300)}. No subí nada.`;
}
