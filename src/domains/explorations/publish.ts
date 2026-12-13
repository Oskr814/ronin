import { sameLogin } from '@platform/integrations/contract/login.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { dayIn } from '@platform/config/timezone.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { issuesOf } from '@platform/integrations/registry/issues-of.js';
import { modelWrites } from '@domains/model/writes.js';
import { ensureAppWorktree } from '@domains/runtime/app.js';
import { memoryDirFor } from './memory.js';
import { runExploration } from './run.js';
import type { RunSummary, ExploreFocus, ExploreWorkerRequest, PublishedRun } from './types.js';
import { hasFocus } from './plan.js';
import { commitAndPush, currentBatch, ensureBatchWorktree, explorationBranch, reconcileApproved, upsertExplorationPr } from './pr.js';
import { runCommitChange } from './commit-changes.js';

// One run of one app, published: committed to the open exploration PR's
// branch (or a new one), with that PR opened or refreshed. And the focus of
// an /explore, read from its issue.

// Today in the exploration's zone (exploreTimezone): the date of a run, and
// the name of the batch a new PR starts.
export function explorationDay(now: Date): string {
  return dayIn(now, config.exploreTimezone);
}

export async function exploreAndPublish(opts: {
  appName: string;
  maxFunctions?: number;
  focus?: ExploreFocus;
  shouldContinue?: () => boolean | Promise<boolean>;
  now?: Date;
}): Promise<PublishedRun> {
  const today = explorationDay(opts.now ?? new Date());
  const { batch } = await currentBatch(today);
  const branch = explorationBranch(batch);
  const batchDir = await ensureBatchWorktree(batch);
  const codeDir = await ensureAppWorktree(opts.appName);
  const memoryDir = memoryDirFor(batchDir, opts.appName);

  await reconcileApproved(opts.appName, memoryDir, batchDir).catch((error) => log.error('exploración: no se pudo reconciliar lo aprobado', error));
  const summary = await runExploration({
    appName: opts.appName,
    codeDir,
    memoryDir,
    today,
    ...(opts.maxFunctions ? { maxFunctions: opts.maxFunctions } : {}),
    ...(hasFocus(opts.focus) ? { focus: opts.focus } : {}),
    ...(opts.shouldContinue ? { shouldContinue: opts.shouldContinue } : {}),
  });

  // No issues here, not even for a bug: a finding gets its issue only once
  // the PR is approved and it's still standing (approveAndMerge,
  // reconcileApproved), so a rejected one never leaves an issue behind.
  await commitAndPush(batchDir, branch, runCommitChange(opts.appName, summary.runId, summary.findings));
  const prNumber = await upsertExplorationPr(batch, batchDir);
  return { summary, prNumber, batch };
}

export function renderRunReply(appName: string, run: PublishedRun): string {
  const { summary } = run;
  const explored = summary.outcomes.filter((o) => o.status === 'explorada').map((o) => `\`${o.planned.functionId}\` (${o.planned.charter})`);
  const failed = summary.outcomes.filter((o) => o.status === 'fallo').map((o) => `\`${o.planned.functionId}\``);
  const lines = summary.unfocused
    ? [
        `No exploré \`${appName}\`: ${summary.unfocused}. Si el pedido es de otra aplicación, pídemelo con esa; si es de esta, cuéntame en qué pantalla está y vuelve a pedirlo.`,
        '',
      ]
    : [
        `Exploré \`${appName}\`${summary.focus?.issue ? ' con foco en lo que pide este issue' : ''}: ${explored.length > 0 ? explored.join(', ') : 'ninguna función'}${failed.length > 0 ? `; fallaron ${failed.join(', ')}` : ''}.`,
        '',
      ];
  if (summary.unfocused) return lines.join('\n').trim();
  if (summary.findings.length === 0 && summary.deferred.length > 0) {
    lines.push(
      `Encontré ${summary.deferred.length} candidato(s), pero la cuenta del agente se quedó sin cuota antes de evaluarlos. Los guardé: la próxima corrida de \`${appName}\` los evalúa y, si pasan, los suma al pull request de exploración.`,
    );
    return lines.join('\n');
  }
  if (summary.findings.length === 0) {
    lines.push(
      `No encontré nada que valga la pena proponer${summary.discarded.length > 0 ? ` (descarté ${summary.discarded.length} candidato(s); el detalle está en la corrida)` : ''}.`,
    );
  } else {
    lines.push(`Propuestas (${summary.findings.length}):`, '');
    for (const f of summary.findings) {
      lines.push(`- **${f.id}** ${f.titulo} — \`${f.gravedad}\``);
    }
  }
  lines.push('', `Están en el pull request de exploración: #${run.prNumber}. Revísalas ahí: al aprobarlo abro un issue por cada una que siga en pie.`);
  if (summary.deferred.length > 0)
    lines.push('', `Otros ${summary.deferred.length} candidato(s) esperan a la próxima corrida: la cuenta del agente se quedó sin cuota antes de evaluarlos.`);
  return lines.join('\n');
}

const REQUEST_MAX = 6000;

// What an issue asks for, as the focus of an /explore on it (#376): its
// title and body, and what people said in its comments — the commands to
// ronin (their name and app) left out, bots' comments too. Undefined
// when nothing but the title and the command is there: that /explore runs as
// at night.
export function issueRequest(
  issue: { title: string; body: string; comments: Array<{ author: string | null; body: string }> },
  bot = config.githubLogin,
): string | undefined {
  const command = new RegExp(`@${bot}\\s+/[\\w-]+(?:[ \\t]+[\\w.-]+(?:[ \\t]+\\d+(?=\\s|$))?)?`, 'gi');
  const said: string[] = [];
  const body = issue.body.trim();
  if (body) said.push(body);
  for (const c of issue.comments) {
    if (!c.author || sameLogin(c.author, bot) || c.author.endsWith('[bot]')) continue;
    // Of the /explore itself, only what comes after its app and count.
    const text = c.body.replace(command, '').trim();
    if (text) said.push(text);
  }
  if (said.length === 0) return undefined;
  return [`# ${issue.title.trim()}`, ...said].join('\n\n').slice(0, REQUEST_MAX);
}

// The focus of an /explore: the request of the issue it was asked on, read
// when the run starts so it has every comment up to then.
// A work of another tracker's: its issue there and its last comments.
export async function issueFocus(trigger: NonNullable<ExploreWorkerRequest['trigger']>): Promise<ExploreFocus | undefined> {
  if (trigger.work) {
    const { work, comments } = await modelWrites('exploration').conversation(trigger.work.ref);
    // What the person who asked for it wrote, as one more comment.
    const asked = trigger.work.text ? [{ author: 'tablero', body: trigger.work.text }] : [];
    const text = issueRequest({ title: work.title, body: work.body, comments: [...comments, ...asked] });
    return text ? { text, issue: trigger.work.key } : undefined;
  }
  if (trigger.issueNumber === null) return undefined;

  const text = issueRequest(await repoIssue(trigger.issueNumber));
  return text ? { text, issue: trigger.issueNumber } : undefined;
}

// An issue of the product repo by its number, with all its comments, from
// the repo's issues integration.
async function repoIssue(number: number): Promise<{ title: string; body: string; comments: Array<{ author: string | null; body: string }> }> {
  const repo = activeRepo().productRepo;
  const tracker = await issuesOf(repo);
  const ref = tracker.work(number);
  if (!ref) throw new Error(`los issues de ${repo} no se numeran por repositorio: no se encuentra el #${number}`);

  const [work, comments] = await Promise.all([tracker.issues.get(ref), tracker.issues.comments(ref)]);

  return { title: work.title, body: work.body, comments };
}
