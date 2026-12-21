// A PR's companion (#898, part 2), in its own process: the agent of the
// PR's workshop, up while someone looks at the PR. It goes on from a copy
// of the workshop's session, so the session that wrote the code stays as
// it was; on a PR without one, its first task reads the change, and that
// becomes the workshop's session. It makes the PR's light presentation
// when someone asks for it (part 3), only reading (access 'read'). And it
// makes the changes asked of it (part 6, changes.ts): for the first one it
// comes back up able to edit (access 'edit'), on the same session, and to
// adjust the data of the PR's preview with `ronin-act app.exec`
// (preview-actions.ts), its only command. What's asked about some lines
// goes to the chat (#959), no longer here.
//
// It goes once nobody has had the PR open for WATCH_MS, or nothing was asked
// for IDLE_MS. The next task launches it again (launch.ts), and that one
// goes on from the copy this one left.
import { setTimeout as sleep } from 'node:timers/promises';
import { agentEffortFor, agentModelFor } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { host } from '@platform/host/host.js';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import type { LiveAccess, LiveAgent } from '@platform/integrations/contract/agent.js';
import { asAgent } from '@platform/agents/agent-user.js';
import { PLUGIN_DIR } from '@platform/agents/agent-task.js';
import { repoAgent } from '@platform/agents/repo-agent.js';
import { keepReading, openWorkshop, refreshWorkshop, touchWorkshop, type Reading } from '@platform/agents/workshop.js';
import { tryLockResource, unlockResource } from '@platform/locks/locks.js';
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { BEAT_MS } from './launch.js';
import { lineTextIn } from '../findings/anchor.js';
import { saveFindings } from '../findings/store.js';
import { numberedDiff } from '../present/diff.js';
import { parseLight } from '../present/light.js';
import { claimPresentation, failPresentations, finishPresentation, roninLogin } from '../present/store.js';
import type { PresentationRow } from '../present/types.js';
import { analyzeNew, leftBy } from './follow-up.js';
import { opening, presentText } from './prompts.js';
import { companionAges, requeue, stampCompanion } from './store.js';
import type { CompanionRequest } from './types.js';
import { BUILD_COMMANDS, changeHandlers } from './changes.js';
import { editResume } from './resume.js';
import { startCompanionActions, type CompanionActions } from './actions.js';
import { claimNextAction, claimNextChange, failWaitingChanges, requeueChanges } from './changes-store.js';

const request = workerRequest<CompanionRequest>();

// Archivos says it's open every minute (useWatch); after this without it, nobody looks.
export const WATCH_MS = 3 * 60_000;
// Open but asked nothing for this long: it goes, and the next question starts it again.
export const IDLE_MS = 30 * 60_000;
const POLL_MS = 1000;
const TOUCH_MS = 5 * 60_000;
// How long changes wait before trying again while a run has the workshop.
const BUSY_MS = 30_000;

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

    // What the one before left half done, if it went in the middle.
    await requeue(db, repo, pr);
    await requeueChanges(db, repo, pr);
    const beat = () => void stampCompanion(db, repo, pr, 'beat_at').catch(() => {});
    beat();
    let beating = setInterval(beat, BEAT_MS);
    let agent: LiveAgent | null = null;
    let actions: CompanionActions | null = null;
    let stopping = false;
    const stop = () => {
      stopping = true;
    };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    try {
      const code = await codeOf(repo);
      const change = code.change(pr);
      const head = await code.code.getChange(change);
      if (head.state !== 'open' || head.fromFork) {
        const why = 'solo se pide sobre un pull request abierto de este repositorio';
        await failPresentations(db, repo, pr, why);
        await failWaitingChanges(db, repo, pr, why);
        return;
      }

      const reading = await openWorkshop(head.branch, `companion #${pr}`);
      const repoAgentNow = repoAgent();
      let gone: string | null = null;
      // Answering, the tier of questions; editing, the quick one of changes (live-edit).
      const startAgent = async (
        access: LiveAccess,
        resume: { resume: string; fork: boolean } | null,
        task: 'pr-question' | 'live-edit' = 'pr-question',
        acting: CompanionActions,
      ) => {
        const made = repoAgentNow.live({
          cwd: reading.dir,
          user: reading.user,
          model: agentModelFor(task) || undefined,
          effort: agentEffortFor(task) || undefined,
          pluginDir: PLUGIN_DIR,
          label: `companion #${pr}`,
          access,
          configDir: reading.agentDir,
          ...(resume ?? {}),
          // ronin-act always (issue.create); to edit, `git rm` (a file the change deletes) and the repository's build tools.
          commands: access === 'edit' ? [...BUILD_COMMANDS, 'git rm', 'ronin-act'] : ['ronin-act'],
          env: acting.env,
          onSpawn: acting.server.bind,
        });
        made.onExit((why) => {
          if (agent === made) gone = why;
        });
        agent = made;
        await made.start();

        return made;
      };
      // The issue the PR closes, for a new one's Linear project: read when one is opened.
      const fromIssue = async () => {
        const [listed] = await code.code.listChanges(code.project, { branch: head.branch, first: 1 });
        const key = listed?.closes.find((k) => k.toLowerCase().startsWith(`${repo.toLowerCase()}#`));

        return key ? Number(key.slice(key.indexOf('#') + 1)) : undefined;
      };
      const acting = await startCompanionActions({ pr, workshop: reading, label: `compañero #${pr}`, fromIssue });
      actions = acting;
      let live = await startAgent('read', reading.resume ? { resume: reading.resume, fork: reading.fork } : null, 'pr-question', acting);
      let editing = false;
      // Whether the agent up now had a turn: only then is its session one to go on with.
      let answered = false;
      // Able to edit, on the session it has: the first change brings it back up so.
      const editor = async () => {
        if (editing) return live;

        const resume = editResume({ sessionId: live.sessionId, answered }, reading);
        const old = live;
        agent = null;
        await old.stop().catch(() => {});
        acting.allowEditing();
        live = await startAgent('edit', resume, 'live-edit', acting);
        editing = true;
        log.info(`compañero ${repo}#${pr}: puede editar el taller`);

        return live;
      };
      log.info(
        `compañero ${repo}#${pr}: arriba en ${reading.dir} (${reading.resume ? (reading.fork ? 'copia de la sesión del taller' : 'su copia de antes') : 'sesión nueva'})`,
      );

      let files: { headSha: string; files: ChangedFile[] } | null = null;
      const filesAt = async (sha: string) => {
        if (files?.headSha !== sha) files = await code.code.changeFiles(change).catch(() => files);

        return files?.files ?? [];
      };
      let first = true;
      let kept = false;
      // Said to the agent: the first message of the process opens with who it is.
      const say = async (text: string, prFiles: ChangedFile[], onEdit?: (path: string) => void) => {
        const said = first ? `${opening({ repo, pr, branch: head.branch, resumed: Boolean(reading.resume), files: prFiles })}\n\n---\n\n${text}` : text;
        first = false;
        const result = await (onEdit ? await editor() : live).ask(said, () => {}, onEdit);
        answered = true;
        if (!kept && live.sessionId) {
          kept = true;
          await keepReading(reading, live.sessionId).catch((error) => log.error(`compañero ${repo}#${pr}: no se pudo guardar su sesión`, error));
        }

        return result;
      };
      // The clone at the asked head, if the branch moved since it was opened.
      const cloneAt = async (sha: string) => {
        const at = await cloneHead(reading);
        if (at === null || at === sha) return at;

        return (await refreshWorkshop(reading.dir, head.branch, `companion #${pr}`).catch(() => false)) ? cloneHead(reading) : at;
      };
      // The light presentation (part 3): its JSON checked against the diff;
      // one that doesn't hold, asked again once with why.
      const present = async (p: PresentationRow) => {
        acting.asking(null);
        const key = { repo, pr, headSha: p.headSha };
        try {
          const at = await cloneAt(p.headSha);
          const prFiles = await filesAt(p.headSha);
          if (files?.headSha !== p.headSha) throw new Error('llegó un commit nuevo mientras se analizaba: vuelve a pedir el análisis');

          const resumed = Boolean(reading.resume);
          const source = p.source === 'run' && resumed ? 'run' : 'reading';
          // Only the commits after the last analysis (part 4), if that one's head is still in the PR.
          const since = p.since;
          const followed = since
            ? await analyzeNew(
                {
                  db,
                  repo,
                  pr,
                  prFiles,
                  cloneAt: at,
                  resumed,
                  origin: source,
                  commits: () => code.code.changeCommits(change),
                  compare: (from, to) => code.code.compareFiles(code.project, from, to),
                  say: (text) => say(text, []),
                },
                { ...p, since },
              )
            : null;
          if (followed) {
            await finishPresentation(db, key, { data: followed, source });
            log.info(`compañero ${repo}#${pr}: analizó lo nuevo hasta ${p.headSha.slice(0, 7)}`);

            return;
          }

          // Its own diff, numbered: the opening goes without one.
          // ronin's own, asked for after its internal review: its summary only, the findings are the review's (#1244).
          const findings = !(p.source === 'run' && p.requestedBy === roninLogin());
          let result = await say(
            presentText({ headSha: p.headSha, cloneAt: at, files: prFiles, diff: numberedDiff(prFiles), resumed, focus: p.focus, findings }),
            [],
          );
          let made;
          try {
            if (!result.ok) throw new Error(result.reply.split('\n')[0] || 'el agente no respondió');
            made = parseLight(result.reply, prFiles);
          } catch (error) {
            result = await say(`Esa respuesta no sirve: ${(error as Error).message}. Responde solo con el objeto JSON de la skill, completo.`, []);
            if (!result.ok) throw new Error(result.reply.split('\n')[0] || 'el agente no respondió');
            made = parseLight(result.reply, prFiles);
          }
          if (made.dropped.length) log.info(`compañero ${repo}#${pr}: la presentación dejó fuera ${made.dropped.join('; ')}`);

          // Anchored on their lines (#1149): what was already found is kept, not found again. Saved
          // before it's done, so what ronin says in the chat when it ends counts them (part 3).
          const saved = await saveFindings(db, { repo, pr, headSha: p.headSha, origin: source, findings: made.findings, lineText: lineTextIn(prFiles) }).catch(
            (error: unknown) => log.error(`compañero ${repo}#${pr}: no se pudieron guardar los hallazgos`, error),
          );
          if (saved)
            log.info(
              `compañero ${repo}#${pr}: hallazgos ${saved.added} nuevos, ${saved.updated} al día, ${saved.kept} ya resueltos, ${saved.skipped} sin líneas`,
            );

          await finishPresentation(db, key, { data: { ...made, ...(saved ? leftBy(made.findings, saved.ids) : {}) }, source });
          log.info(`compañero ${repo}#${pr}: presentó ${p.headSha.slice(0, 7)} (${made.findings.length} hallazgos)`);
        } catch (error) {
          log.error(`compañero ${repo}#${pr}: no pudo presentar`, error);
          await finishPresentation(db, key, { error: (error as Error).message.split('\n')[0].slice(0, 300) });
        }
      };

      const changes = changeHandlers({
        db,
        repo,
        pr,
        branch: head.branch,
        reading,
        filesAt,
        ask: async (text, onEdit) => {
          const result = await say(text, [], onEdit);

          return { ok: result.ok, reply: result.reply };
        },
      });
      // A run has the workshop: changes and actions wait until then.
      let busyUntil = 0;
      const busy = (done: 'done' | 'busy') => {
        if (done === 'busy') busyUntil = Date.now() + BUSY_MS;
      };

      let lastAsked = Date.now();
      let touched = Date.now();
      // What's asked of the changes and the changes first; then a presentation asked for.
      const next = async (): Promise<(() => Promise<void>) | null> => {
        if (Date.now() >= busyUntil) {
          const a = await claimNextAction(db, repo, pr);
          if (a)
            return async () => {
              acting.asking(null);
              busy(await changes.action(a));
            };

          const c = await claimNextChange(db, repo, pr);
          if (c)
            return async () => {
              acting.asking({ by: c.askedBy, path: c.path, from: c.from, to: c.to });
              busy(await changes.change(c));
            };
        }

        const p = await claimPresentation(db, repo, pr);

        return p ? () => present(p) : null;
      };
      while (!stopping && !gone) {
        let job = await next();
        if (!job) {
          const ages = await companionAges(db, repo, pr);
          const watched = ages.watched_at !== null && ages.watched_at < WATCH_MS;
          if (!watched || Date.now() - lastAsked > IDLE_MS) {
            // Going: no longer up for what's asked from now on, which
            // launches another; what was asked just before is still this one's.
            clearInterval(beating);
            await stampCompanion(db, repo, pr, 'beat_at', null);
            job = await next();
            if (!job) break;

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
        await job();
      }
      if (gone) log.error(`compañero ${repo}#${pr}: el agente se fue (${gone})`);
    } catch (error) {
      log.error(`compañero ${repo}#${pr}: no pudo seguir`, error);
      const why = (error as Error).message.split('\n')[0];
      await failPresentations(db, repo, pr, `no se pudo presentar: ${why}`).catch(() => {});
      await failWaitingChanges(db, repo, pr, `no se pudo hacer: ${why}`).catch(() => {});
    } finally {
      clearInterval(beating);
      await (agent as LiveAgent | null)?.stop().catch(() => {});
      await (actions as CompanionActions | null)?.server.close().catch(() => {});
      await stampCompanion(db, repo, pr, 'beat_at', null).catch(() => {});
      // Gone, not starting: what's asked from now on launches another (launch.ts).
      await stampCompanion(db, repo, pr, 'launched_at', null).catch(() => {});
      await unlockResource(lockName(pr));
      process.off('SIGTERM', stop);
      process.off('SIGINT', stop);
      log.info(`compañero ${repo}#${pr}: se fue`);
    }
  });
}

runWorker(`compañero #${request.pr}`, main);
