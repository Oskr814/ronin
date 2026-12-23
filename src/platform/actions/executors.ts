import { randomBytes } from 'node:crypto';
import { answerTableroMention } from '../commands/mentions.js';
import { join } from 'node:path';
import type { CommentKind } from '../commands/comment.js';
import { closingRefs, HELP_FOOTER_MARKER, WORK_REF_MARKER } from '@platform/integrations/contract/change-body.js';
import { signedAs } from '@platform/integrations/contract/signature.js';
import { host } from '../host/host.js';
import { activeCode, activeIssues, commentAsRonin, commentOnIssueAsRonin, replyAsRonin, threadOfComment } from './ronin-writes.js';
import { asAgent, type AgentUser } from '../agents/agent-user.js';
import { findIssues } from '@platform/integrations/registry/find-issues.js';
import { activeRepo } from '../agents/repo-context.js';
import type { TechnicalProposal } from '../agents/scope.js';
import { queueLinearAssignment } from '../linear/linear-assign.js';
import { log } from '../logger.js';
import { ActionRefused, prNumberOf, type CheckoutState, type RunScope, type ValidAction } from './catalog.js';
import type { RunStage } from './stage.js';
import { remoteBranchOf } from '../git/ronin-branch.js';
import { pushTarget } from './push-target.js';
import { githubWeb } from '@platform/integrations/github/web.js';

// What each action does, once catalog.ts accepted it: as ronin, with its
// write token — the agent only ever sees the result. Called inside the
// run's withActiveRepo: what goes to its pull request goes through the
// repo's code integration (ronin-writes.ts), with the connection's account.

// The run's checkout, and how to run git in it: as the agent's user when it
// owns it (agent-user.ts) — its config and hooks are the agent's to write,
// so root never runs git there. `repo` is the shared clone, root's own.
export interface RunCheckout {
  dir: string;
  repo: string;
  git: (args: string[]) => Promise<string>;
}

export function rootCheckout(dir: string, repo: string): RunCheckout {
  return { dir, repo, git: async (args) => (await host().exec('git', args, { cwd: dir })).stdout.trim() };
}

export function agentCheckout(dir: string, repo: string, user: AgentUser): RunCheckout {
  return { dir, repo, git: async (args) => (await host().exec('git', args, asAgent(user, { cwd: dir }))).stdout.trim() };
}

async function rootGit(cwd: string, args: string[]): Promise<string> {
  return (await host().exec('git', args, { cwd })).stdout.trim();
}

export async function checkoutState(checkout: RunCheckout, scope: RunScope): Promise<CheckoutState> {
  const startSha = scope.startSha ?? 'HEAD';
  const parent = (ref: string) => checkout.git(['rev-parse', `${ref}^`]).catch(() => null);
  const contains = (ancestor: string) =>
    checkout.git(['merge-base', '--is-ancestor', ancestor, 'HEAD']).then(
      () => true,
      () => false,
    );
  const push = scope.push;
  return {
    head: await checkout.git(['rev-parse', 'HEAD']),
    parentOfHead: await parent('HEAD'),
    parentOfStart: await parent(startSha),
    dirty: (await checkout.git(['status', '--porcelain', '--untracked-files=no'])) !== '',
    onBase: push?.mode === 'branch' ? await contains(push.baseSha) : false,
    onStart: await contains(startSha),
  };
}

// Why a push was refused, in words for the agent. Only git's own `[rejected]`
// is the lease (someone pushed meanwhile); a `[remote rejected]` is GitHub
// saying no for its own reason, which goes to the agent as it came: on
// Contoso/contoso#578 a change to .github/workflows/, refused for a token
// without the `workflow` scope, read as "someone pushed" and blocked the issue
// with nothing to answer.
export function pushRefusal(stderr: string): string | null {
  if (/\[rejected\]|stale info/i.test(stderr)) return 'alguien subió otro commit a la rama mientras trabajabas: no se subió nada';
  const remote = /\[remote rejected\][^\n]*/i.exec(stderr);
  if (!remote) return null;
  const reason = /\((.+)\)\s*$/.exec(remote[0])?.[1]?.trim() ?? 'sin motivo';
  if (/workflows?`? (scope|permission)/i.test(reason)) {
    return `GitHub no deja subir cambios a .github/workflows/ con el token de ronin, que no tiene permiso \`workflow\` (${reason}): no se subió nada. No es algo que puedas resolver: repórtalo con needs-info y waitingFor "task", con el cambio que falta en summary.`;
  }
  return `GitHub rechazó la subida: ${reason}. No se subió nada.`;
}

// What the agent gets back, besides "ok".
export type ActionResult = Record<string, unknown>;

// The services a run's tests need, from the repo's compose (#257): given by
// the task (domains/runtime/services.ts), which knows the compose.
// Unknown services are refused there, with the ones there are.
export interface RunServices {
  up(services: string[]): Promise<Record<string, Record<string, number>>>;
  run(service: string, command: string): Promise<{ exitCode: number; output: string }>;
  close(): Promise<void>;
}

// The app a run works on, already up (#257, app.exec): its compose stack,
// for a command in one of its services. Given by the task that brought it
// up (domains/runtime/services.ts's appStack).
export interface RunApp {
  // `stdin`: what the command reads, as a SQL script for psql.
  exec(service: string, command: string, oneOff: boolean, stdin?: string): Promise<{ exitCode: number; output: string }>;
}

// The bitácora of the repo and its apps, for a run that changes code
// (#442, domains/knowledge/code.ts). `startSha`: the commit the run started
// from, what what it reads is checked against and what it writes is based on.
export interface RunKnowledge {
  show(startSha: string, bitacora: string | undefined, ids: string[]): Promise<ActionResult>;
  learn(startSha: string, bitacora: string, learned: Record<string, unknown>): Promise<ActionResult>;
}

// A slice of a plan as tasks.set leaves it: its detail is null when the
// plan gave only its title (#1002).
export interface PlannedSlice {
  title: string;
  body: string | null;
  dependsOn: number[];
}

// Where a plan's tasks go (tasks.set): the work's, in the model (B3, #501).
export type RunTasks = (slices: PlannedSlice[]) => Promise<void>;

// Where a work's technical proposal goes (work.propose, #839): the work's,
// in the model, with the scope it gives.
export type RunPropose = (proposal: TechnicalProposal) => Promise<void>;

// How the PR of a work's task opens (pr.create, #501 B4): through the code
// integration, with the line that ties it to the work on top, and written
// in the model.
export type RunOpenChange = (input: { title: string; body: string }) => Promise<{ number: number; url: string }>;

// Where ronin's repo keeps a staged commit, by the branch it goes to.
export const stagedRef = (branch: string) => `refs/ronin/staged/${branch}`;

// How a comment on the run's work goes out when it isn't a GitHub issue
// of the repo (#501, B6a): through its issues integration.
export type RunComment = (body: string) => Promise<{ url?: string }>;

// An issue of the repo handed to ronin when ronin can't be assigned it (a
// GitHub App, #610): delegated in the model.
export type RunOpenIssue = (input: { title: string; body: string; assignRonin: boolean }) => Promise<OpenedIssue>;

// What a run's actions reach besides GitHub and its checkout.
export interface RunTools {
  services?: RunServices;
  app?: RunApp;
  knowledge?: RunKnowledge;
  tasks?: RunTasks;
  propose?: RunPropose;
  openChange?: RunOpenChange;
  stage?: RunStage;
  comment?: RunComment;
  openIssue?: RunOpenIssue;
}

// The checkout's HEAD into the shared repo, through a bundle the agent's
// user writes: root only ever reads a file, never runs git in the agent's
// repo. Checked again here, in root's repo — the agent could have changed
// HEAD after the action was validated: against what the push mode allows.
async function takeHead(scope: RunScope, checkout: RunCheckout): Promise<string> {
  const mode = scope.push ?? { mode: 'amend' as const };
  const start = scope.startSha!;
  // What the bundle leaves out, because root's repo already has it.
  const anchor = mode.mode === 'amend' ? await rootGit(checkout.repo, ['rev-parse', `${start}^`]) : mode.mode === 'branch' ? mode.baseSha : start;
  // In the checkout's git directory: .git in a clone, but in a worktree
  // (a runner without agent users) .git is a file pointing elsewhere.
  const bundle = join(await checkout.git(['rev-parse', '--absolute-git-dir']), 'ronin-push.bundle');
  await checkout.git(['bundle', 'create', bundle, 'HEAD', `^${anchor}`]);
  const ref = `refs/ronin/push/${randomBytes(6).toString('hex')}`;
  try {
    await rootGit(checkout.repo, ['fetch', '--quiet', '--no-tags', bundle, `+HEAD:${ref}`]);
    const sha = await rootGit(checkout.repo, ['rev-parse', ref]);
    const descends = (ancestor: string) =>
      rootGit(checkout.repo, ['merge-base', '--is-ancestor', ancestor, sha]).then(
        () => true,
        () => false,
      );
    if (sha === start) throw new ActionRefused('no hay nada que subir: el commit es el mismo con el que empezaste');
    if (mode.mode === 'amend' && (await rootGit(checkout.repo, ['rev-parse', `${sha}^`])) !== anchor) {
      throw new ActionRefused('el commit tiene que ser un amend del commit con el que empezaste (git commit --amend), no uno nuevo');
    }
    if (mode.mode === 'branch' && !(await descends(anchor))) throw new ActionRefused('la rama tiene que salir de su base: no la rebases sobre otra cosa');
    if (mode.mode === 'fast-forward' && !(await descends(start)))
      throw new ActionRefused('solo commits nuevos encima del que empezaste: nunca amend, rebase ni force-push');
    if (scope.trailer) {
      // An amend's only new commit is the amended one: on a merge (resolve-conflicts'),
      // what it brings from the base isn't ronin's and carries no trailer.
      const unsigned = await commitsWithout(checkout.repo, mode.mode === 'amend' ? `${start}^@` : anchor, sha, scope.trailer);
      if (unsigned.length) {
        throw new ActionRefused(
          `cada commit lleva al final de su mensaje la línea "${scope.trailer}", y ${unsigned.map((c) => c.slice(0, 7)).join(', ')} no la tiene: agrégala (git commit --amend, o git rebase -i para los anteriores) y vuelve a subir`,
        );
      }
    }
    return sha;
  } finally {
    await rootGit(checkout.repo, ['update-ref', '-d', ref]).catch(() => {});
  }
}

// The commits of `to` that `from` doesn't have, without a line of the
// trailer's kind (`Ronin-Run:`): this run's, or an earlier run's on the same
// branch. `from` can name several commits (`<sha>^@`, every parent).
async function commitsWithout(repo: string, from: string, to: string, trailer: string): Promise<string[]> {
  const key = `${trailer.slice(0, trailer.indexOf(':'))}:`;
  const log = await rootGit(repo, ['log', '--format=%H%x00%B%x1e', to, '--not', from]);

  return log
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => entry.split('\x00'))
    .filter(([, message]) => !(message ?? '').split('\n').some((line) => line.trim().startsWith(key)))
    .map(([sha]) => sha!);
}

// What the branch on origin must still be for the push to go: the commit
// the run started from (amend, fast-forward), or what the branch had when
// the run started, nothing included (its own branch).
function leaseOf(scope: RunScope, branch: string): string {
  const push = scope.push;
  if (push?.mode === 'branch') return `--force-with-lease=refs/heads/${branch}:${push.remoteSha ?? ''}`;
  return `--force-with-lease=refs/heads/${branch}:${scope.startSha}`;
}

// What a new description must keep of the current one: its "Closes #N"
// first line, which links the PR to its issue, and ronin's help footer, from
// its marker on. It closes no issue the current one doesn't. Null when it
// keeps them; the reason otherwise.
export function bodyKeepsWhatItMust(current: string, next: string): string | null {
  // The line ronin put on top: the work's reference (B4), or the
  // "Closes #N" of the PRs opened before it.
  const first = current.trimStart().split('\n')[0]!;
  const keep = first.includes(WORK_REF_MARKER) ? first : /^Closes #\d+/i.exec(first)?.[0];
  if (keep && !next.trimStart().startsWith(keep)) return `la descripción tiene que seguir empezando con "${keep}"`;
  const had = new Set(closingRefs(current));
  const added = closingRefs(next).filter((ref) => !had.has(ref));
  if (added.length > 0) return `la descripción no puede cerrar issues que antes no cerraba: saca "${added.join('", "')}"`;
  const at = current.indexOf(HELP_FOOTER_MARKER);
  if (at >= 0 && !next.trimEnd().endsWith(current.slice(at).trimEnd()))
    return `todo desde la línea "${HELP_FOOTER_MARKER}" tiene que quedar exactamente como está`;
  return null;
}

// The pull request a new issue comes from, as a link: in another tracker a
// bare #12 is nothing.
export const changeLink = (prNumber: number): string => `[#${prNumber}](${githubWeb(`${activeRepo().productRepo}/pull/${prNumber}`)})`;

// Where on GitHub the comment that asked for something is; a request from
// the tablero (#446) isn't there.
function commentUrl(prNumber: number, comment: { id: number; kind: CommentKind }): string | null {
  const pr = githubWeb(`${activeRepo().productRepo}/pull/${prNumber}`);
  switch (comment.kind) {
    case 'issue':
      return `${pr}#issuecomment-${comment.id}`;
    case 'review':
      return `${pr}#discussion_r${comment.id}`;
    case 'review-body':
      return `${pr}#pullrequestreview-${comment.id}`;
    case 'command':
      return null;
  }
}

// An issue as a run opened it: what people call it (#12, ENG-12), and its
// number where the tracker numbers them by repo.
export interface OpenedIssue {
  key: string;
  url: string;
  number?: number;
}

// An issue of the repo, as ronin, with its number: what the model and
// Linear's sync take (delegateRepoIssue, queueLinearAssignment). Only where
// the tracker numbers its issues by repo (numbered-issues.ts).
export async function createIssue(body: string, title: string): Promise<{ number: number; url: string }> {
  const repo = await activeIssues();
  const work = await repo.issues.createAs({ title, body: signedAs(repo.issues.actor, body), project: repo.project }, null);
  // The number people call it by, the one at the end of its key (#12),
  // when it names the same work again.
  const number = Number(/(\d+)$/.exec(work.key)?.[1]);
  if (repo.ref(number).id !== work.ref.id) throw new Error(`issue.create: ${work.key} no tiene un número en ${repo.project.repo}`);

  return { number, url: work.url };
}

// The issues each run opened (issue.create), against its limit.
const opened = new WeakMap<RunScope, number>();

export async function executeAction(
  scope: RunScope,
  checkout: RunCheckout,
  action: ValidAction,
  { services, app, knowledge, tasks, propose, openChange, stage, comment, openIssue }: RunTools = {},
): Promise<ActionResult> {
  // What it answers on a published pull request waits for its commit (#1256).
  if (stage?.hold && (action.name === 'pr.reply' || action.name === 'pr.comment' || action.name === 'pr.resolve-thread')) {
    await stage.hold({ action, prNumber: prNumberOf(scope), triggers: scope.triggers });
    // tone: keep, an answer to the agent.
    return { staged: true, note: 'sale cuando ronin suba tu commit al pull request, después de revisarlo' };
  }

  switch (action.name) {
    case 'pr.reply': {
      // A request from the tablero (#446) is answered there, not on GitHub.
      const asked = scope.triggers.find((t) => t.id === action.input.commentId && t.kind === 'command');
      if (asked) {
        await answerTableroMention(asked.id, action.input.body);
        return {};
      }

      await replyAsRonin(prNumberOf(scope), { id: action.input.commentId, kind: 'review' }, action.input.body);
      return {};
    }
    case 'pr.comment': {
      // A run that only answers requests from the tablero says it there.
      const asked = scope.triggers.length > 0 && scope.triggers.every((t) => t.kind === 'command') ? scope.triggers[0] : undefined;
      if (asked) {
        await answerTableroMention(asked.id, action.input.body);
        return {};
      }
      return { url: (await commentAsRonin(prNumberOf(scope), action.input.body)).url };
    }
    case 'pr.resolve-thread': {
      // The thread by its first comment, which catalog.ts checked is one of the run's.
      const repo = await activeCode();
      const number = prNumberOf(scope);
      const thread = await threadOfComment(repo, number, action.input.commentId);
      // tone: keep, an answer to the agent.
      if (!thread) throw new ActionRefused(`el hilo del comentario ${action.input.commentId} ya no está en el PR`);
      await repo.code.resolveThread(repo.change(number), thread, true, null);
      return {};
    }
    case 'pr.update-body': {
      // Staged (#1220): the description ronin opens it with.
      if (stage?.change) {
        const current = await stage.body?.();
        // tone: keep, an answer to the agent.
        if (current === null || current === undefined) throw new ActionRefused('esta corrida todavía no tiene un PR que describir');
        const refused = bodyKeepsWhatItMust(current, action.input.body);
        if (refused) throw new ActionRefused(refused);
        await stage.change({ body: action.input.body });
        return { staged: true };
      }
      const repo = await activeCode();
      const change = repo.change(prNumberOf(scope));
      const refused = bodyKeepsWhatItMust((await repo.code.getChange(change)).body, action.input.body);
      if (refused) throw new ActionRefused(refused);
      await repo.code.updateChange(change, { body: signedAs(repo.code.actor, action.input.body) });
      return {};
    }
    case 'pr.create': {
      const pr = scope.pr!;
      // Staged (#1220): ronin opens it when it publishes the commit.
      if (stage?.change) {
        // tone: keep, an answer to the agent.
        if (!(await stage.change({ title: action.input.title, body: action.input.body }))) throw new ActionRefused('primero sube el commit con git.push');
        // tone: keep, an answer to the agent.
        return { staged: true, note: 'ronin abre el PR cuando publique la rama, al terminar la corrida' };
      }
      // Only once its branch is on origin: GitHub won't open it otherwise,
      // and the agent should hear why.
      const branch = remoteBranchOf(scope.headRef!);
      const pushed = await rootGit(checkout.repo, ['ls-remote', 'origin', `refs/heads/${branch}`]);
      // tone: keep, an answer to the agent.
      if (!pushed) throw new ActionRefused('la rama no está en GitHub todavía: súbela con git.push antes de abrir el PR');
      if (openChange) return await openChange({ title: action.input.title, body: action.input.body });
      // Without the work's tools, straight through the code integration.
      const repo = await activeCode();
      const ref = await repo.code.openChange({
        project: repo.project,
        branch,
        base: pr.base,
        title: action.input.title,
        body: signedAs(repo.code.actor, action.input.body),
        draft: pr.draft,
      });
      const opened = await repo.code.getChange(ref);
      return { number: opened.number, url: opened.url };
    }
    case 'issue.comment': {
      // A run that only answers requests from the tablero (#446) says it there.
      const asked = scope.triggers.length > 0 && scope.triggers.every((t) => t.kind === 'command') ? scope.triggers[0] : undefined;
      if (asked) {
        await answerTableroMention(asked.id, action.input.body);
        return {};
      }
      const number = scope.issue!.number;
      if (number === null) {
        // tone: keep, an answer to the agent.
        if (!comment) throw new ActionRefused('esta corrida no puede comentar en el issue de su trabajo');
        return await comment(action.input.body);
      }
      return { url: (await commentOnIssueAsRonin(number, action.input.body)).url };
    }
    case 'issue.update-body': {
      const issue = scope.issue!;
      // tone: keep, an answer to the agent.
      if (issue.number === null) throw new ActionRefused('la descripción de este issue no se cambia desde una corrida');
      const repo = await activeIssues();
      const work = repo.ref(issue.number);
      const next = issue.body === 'append' ? `${(await repo.issues.get(work)).body.trimEnd()}\n\n${action.input.body}` : action.input.body;
      await repo.issues.updateBody(work, next);
      return {};
    }
    case 'issue.create': {
      const limit = scope.newIssues!;
      const count = opened.get(scope) ?? 0;
      if (count >= limit.max) throw new ActionRefused(`esta corrida ya abrió ${count} issue(s), el máximo: deja el resto redactado en tu respuesta`);
      const pr = prNumberOf(scope);
      const asked = action.input.fromCommentId !== undefined ? scope.triggers.find((t) => t.id === action.input.fromCommentId) : scope.triggers[0];
      const url = asked ? commentUrl(pr, asked) : null;
      // Where it came from, written by ronin: the agent can't leave it out.
      const footer = `---\nSurgió en ${changeLink(pr)}${url ? `, en [este comentario](${url})` : ', a pedido desde el tablero de ronin'}.`;
      if (!openIssue) throw new ActionRefused('esta corrida no abre issues');
      // In the workspace's tracker, and handed to ronin there (domains/model/run-issue.ts).
      const issue = await openIssue({ title: action.input.title, body: `${action.input.body}\n\n${footer}`, assignRonin: action.input.assignRonin });
      opened.set(scope, count + 1);
      if (issue.number !== undefined && limit.fromIssue !== undefined) {
        await queueLinearAssignment({ number: issue.number, fromIssue: limit.fromIssue }).catch((error) =>
          log.error(`Linear: no se pudo encolar el proyecto de ${issue.key}`, error),
        );
      }

      return { issue: issue.key, url: issue.url };
    }
    case 'issue.search':
      return { ...(await findIssues(activeRepo().productRepo, action.input.query)) };
    case 'git.push': {
      const sha = await takeHead(scope, checkout);
      // With the name the repository's rules asked for, if the agent gave it one (#991).
      const branch = await pushTarget(scope, checkout);
      // Staged (#1220): kept in ronin's repo, with what the branch had when the run started, for the push ronin makes.
      if (stage) {
        await rootGit(checkout.repo, ['update-ref', stagedRef(branch), sha]);
        await stage.commit({ sha, branch, lease: scope.push?.mode === 'branch' ? scope.push.remoteSha : scope.startSha! });
        // tone: keep, an answer to the agent.
        if (!stage.change) return { sha, staged: true, note: 'ronin lo sube al pull request después de revisarlo, al terminar la corrida' };
        return { sha, staged: true, note: 'ronin sube la rama cuando la publique, al terminar la corrida' };
      }
      // Leased on the commit the run started from: if someone pushed to the
      // branch meanwhile, their work stays and the agent is told.
      try {
        await rootGit(checkout.repo, ['push', leaseOf(scope, branch), 'origin', `${sha}:refs/heads/${branch}`]);
      } catch (error) {
        const refusal = pushRefusal(String((error as { stderr?: string }).stderr ?? error));
        if (refusal) throw new ActionRefused(refusal);
        throw error;
      }
      return { sha };
    }
    case 'services.up':
      if (!services) throw new ActionRefused('esta corrida no tiene servicios');
      return { ports: await services.up(action.input.services) };
    case 'services.run':
      if (!services) throw new ActionRefused('esta corrida no tiene servicios');
      return await services.run(action.input.service, action.input.command);
    case 'app.exec':
      // tone: keep, an answer to the agent.
      if (!app) throw new ActionRefused('esta corrida no tiene una app levantada');
      return await app.exec(action.input.service, action.input.command, action.input.oneOff, action.input.stdin);
    case 'knowledge.show':
      if (!knowledge || !scope.startSha) throw new ActionRefused('esta corrida no tiene bitácora');
      return await knowledge.show(scope.startSha, action.input.bitacora, action.input.ids);
    case 'knowledge.learn': {
      if (!knowledge || !scope.startSha) throw new ActionRefused('esta corrida no tiene bitácora');
      const { bitacora, ...learned } = action.input;
      return await knowledge.learn(scope.startSha, bitacora, learned);
    }
    case 'tasks.set':
      if (!tasks) throw new ActionRefused('esta corrida no planea slices');
      await tasks(action.input.slices);
      return {};
    case 'work.propose': {
      if (!propose) throw new ActionRefused('esta corrida no deja una propuesta técnica');
      // Before the code: a proposal written once the code is there would only describe it.
      const changed =
        (await checkout.git(['status', '--porcelain'])) !== '' || (scope.startSha && (await checkout.git(['rev-parse', 'HEAD'])) !== scope.startSha);
      // tone: keep, an answer to the agent.
      if (changed) throw new ActionRefused('la propuesta técnica va antes del código, y el checkout ya tiene cambios');
      await propose({ ...action.input, ruleDefined: true });
      return {};
    }
    case 'result.report':
      return {};
    default:
      // The chat's (#1081): the API runs them, never a run.
      throw new ActionRefused(`una corrida no puede usar "${action.name}"`);
  }
}
