// A PR's companion (#898, part 2), in its own process: the agent of the
// PR's workshop, up while someone looks at the PR, answering what's asked
// about the lines they select in Archivos, one at a time. It goes on from
// a copy of the workshop's session (--fork-session), so the session that
// wrote the code stays as it was; on a PR without one, its first question
// reads the change, and that becomes the workshop's session. It only
// reads: its tools are Read, Glob and Grep.
//
// It goes once nobody has had the PR open for WATCH_MS, or nothing was asked
// for IDLE_MS. The next question launches it again (launch.ts), and that one
// goes on from the copy this one left.
import { setTimeout as sleep } from 'node:timers/promises';
import { config, agentEffortFor, agentModelFor } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { getPrFiles, getPrHead, type PrFile } from '@platform/github/github.js';
import { host } from '@platform/host/host.js';
import { LiveClaude } from '@platform/agents/live-claude.js';
import { asAgent } from '@platform/agents/agent-user.js';
import { PLUGIN_DIR } from '@platform/agents/agent-task.js';
import { repoAccount } from '@platform/agents/repo-agent.js';
import { keepReading, openWorkshop, refreshWorkshop, touchWorkshop, type Reading } from '@platform/agents/workshop.js';
import { tryLockResource, unlockResource } from '@platform/locks/locks.js';
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { BEAT_MS } from './launch.js';
import { opening, questionText } from './prompts.js';
import { claimNext, companionAges, failWaiting, finishPrQuestion, stampCompanion, type StoredQuestion } from './store.js';
import type { CompanionRequest } from './types.js';

const request = workerRequest<CompanionRequest>();

// Archivos says it's open every minute (useWatch); after this without it, nobody looks.
export const WATCH_MS = 3 * 60_000;
// Open but asked nothing for this long: it goes, and the next question starts it again.
export const IDLE_MS = 30 * 60_000;
const POLL_MS = 1000;
const TOUCH_MS = 5 * 60_000;
const TOOLS = ['Read', 'Glob', 'Grep'];

const lockName = (pr: number) => `companion-${pr}`;

async function cloneHead(reading: Reading): Promise<string | null> {
  return host()
    .exec('git', ['rev-parse', 'HEAD'], asAgent(reading.user, { cwd: reading.dir }))
    .then((r) => r.stdout.trim())
    .catch(() => null);
}

async function main(): Promise<void> {
  const db = getDb();
  const { repo, pr } = request;
  await withProductRepo(repo, async () => {
    // One per PR: another already up answers.
    if (!(await tryLockResource(lockName(pr)))) return;

    const beat = () => void stampCompanion(db, repo, pr, 'beat_at').catch(() => {});
    beat();
    let beating = setInterval(beat, BEAT_MS);
    let agent: LiveClaude | null = null;
    let stopping = false;
    const stop = () => {
      stopping = true;
    };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    try {
      const head = await getPrHead(pr);
      if (head.state !== 'OPEN' || head.isCrossRepository) {
        await failWaiting(db, repo, pr, 'solo se pregunta sobre un pull request abierto de este repositorio');
        return;
      }

      const reading = await openWorkshop(head.headRefName, `companion #${pr}`);
      const { account, claudeConfigDir } = repoAccount();
      const live = new LiveClaude({
        command: config.claudeCommand,
        cwd: reading.dir,
        user: reading.user,
        account,
        claudeConfigDir,
        model: agentModelFor('pr-question') || undefined,
        effort: agentEffortFor('pr-question') || undefined,
        pluginDir: PLUGIN_DIR,
        label: `companion #${pr}`,
        tools: TOOLS,
        configDir: reading.claude,
        ...(reading.resume ? { resume: reading.resume, fork: reading.fork } : {}),
      });
      agent = live;
      let gone: string | null = null;
      live.onExit((why) => {
        gone = why;
      });
      await live.start();
      log.info(
        `compañero ${repo}#${pr}: arriba en ${reading.dir} (${reading.resume ? (reading.fork ? 'copia de la sesión del taller' : 'su copia de antes') : 'sesión nueva'})`,
      );

      let files: { headSha: string; files: PrFile[] } | null = null;
      const filesAt = async (sha: string) => {
        if (files?.headSha !== sha) files = await getPrFiles(pr).catch(() => files);

        return files?.files ?? [];
      };
      let first = true;
      let kept = false;
      let costSoFar = 0;
      const answer = async (q: StoredQuestion) => {
        let at = await cloneHead(reading);
        const moved = at !== null && at !== q.headSha;
        if (moved && (await refreshWorkshop(reading.dir, head.headRefName, `companion #${pr}`).catch(() => false))) at = await cloneHead(reading);
        const prFiles = await filesAt(q.headSha);
        const text = questionText(
          q,
          prFiles.find((f) => f.path === q.path),
          at,
        );
        const said = first ? `${opening({ repo, pr, branch: head.headRefName, resumed: Boolean(reading.resume), files: prFiles })}\n\n---\n\n${text}` : text;
        first = false;
        const result = await live.ask(said, () => {});
        const cost = result.costUsd !== null ? result.costUsd - costSoFar : null;
        if (result.costUsd !== null) costSoFar = result.costUsd;
        if (!kept && live.sessionId) {
          kept = true;
          await keepReading(reading, live.sessionId).catch((error) => log.error(`compañero ${repo}#${pr}: no se pudo guardar su sesión`, error));
        }
        if (result.ok && result.reply) await finishPrQuestion(db, q.id, { answer: result.reply, costUsd: cost });
        else await finishPrQuestion(db, q.id, { error: result.reply.split('\n')[0] || 'el agente no respondió' });
      };

      let lastAsked = Date.now();
      let touched = Date.now();
      while (!stopping && !gone) {
        let q = await claimNext(db, repo, pr);
        if (!q) {
          const ages = await companionAges(db, repo, pr);
          const watched = ages.watched_at !== null && ages.watched_at < WATCH_MS;
          if (!watched || Date.now() - lastAsked > IDLE_MS) {
            // Going: no longer up for a question asked from now on, which
            // launches another; one asked just before is still this one's.
            clearInterval(beating);
            await stampCompanion(db, repo, pr, 'beat_at', null);
            q = await claimNext(db, repo, pr);
            if (!q) break;

            beat();
            beating = setInterval(beat, BEAT_MS);
          } else {
            if (Date.now() - touched > TOUCH_MS) {
              touched = Date.now();
              await touchWorkshop(reading.dir).catch(() => {});
            }
            await sleep(POLL_MS);
            continue;
          }
        }

        lastAsked = Date.now();
        await answer(q);
      }
      if (gone) log.error(`compañero ${repo}#${pr}: el agente se fue (${gone})`);
    } catch (error) {
      log.error(`compañero ${repo}#${pr}: no pudo seguir`, error);
      await failWaiting(db, repo, pr, `no se pudo responder: ${(error as Error).message.split('\n')[0]}`).catch(() => {});
    } finally {
      clearInterval(beating);
      await agent?.stop().catch(() => {});
      await stampCompanion(db, repo, pr, 'beat_at', null).catch(() => {});
      await unlockResource(lockName(pr));
      process.off('SIGTERM', stop);
      process.off('SIGINT', stop);
      log.info(`compañero ${repo}#${pr}: se fue`);
    }
  });
}

runWorker(`compañero #${request.pr}`, main);
