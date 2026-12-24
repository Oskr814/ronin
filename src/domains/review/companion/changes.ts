import type { Db } from '@platform/db/db.js';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { host } from '@platform/host/host.js';
import { markWorkshopChanges, whileWorkshopFree, workshopChanges, type Reading } from '@platform/agents/workshop.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import type { LiveCheckout } from '@platform/git/live-checkout.js';
import { bringCommits, discardCommits, dropBranch, dropEdits, keepCommits, SendRefused, sendCommits, undoCommit } from '@platform/git/workshop-commits.js';
import { log } from '@platform/logger.js';
import { commitAsked, markChanges, settleChanges } from './commit.js';
import { branchSubjects, subjectRule } from '@platform/git/commit-style.js';
import { changeReply, changeText, hookText } from './prompts.js';
import {
  broughtBack,
  closeChanges,
  closeKept,
  finishAction,
  finishChange,
  keptChanges,
  pendingChanges,
  undoneChange,
  type StoredAction,
  type StoredChange,
} from './changes-store.js';

// The changes asked of a PR's companion (#898, part 6), in its process: the
// agent edits the workshop and ronin commits what it wrote, one commit per
// change, without pushing; and what's asked of those commits. All of it
// holding the workshop, so no run works in it meanwhile; while one does,
// the change or the action waits for it ('busy'). The workshop says it has
// changes (markWorkshopChanges) from the first one until they're sent,
// discarded or kept apart: nothing brings it back to origin meanwhile. They
// go apart only when a run of ronin needs the workshop (#1028), and come
// back when their owner asks.

export const keptBranch = (headRef: string) => `${headRef}-vivo`;

export interface ChangeDeps {
  db: Db;
  repo: string;
  pr: number;
  branch: string;
  reading: Reading;
  // A turn of the agent, able to edit: each file it writes, to onEdit.
  ask(text: string, onEdit: (path: string) => void): Promise<{ ok: boolean; reply: string }>;
  filesAt(sha: string): Promise<ChangedFile[]>;
}

type Done = 'done' | 'busy';

export { BUILD_COMMANDS, HOOK_RETRIES } from './commit.js';

const firstLine = (error: unknown) => (error as Error).message.split('\n')[0]!.slice(0, 300);

export function changeHandlers(deps: ChangeDeps) {
  const { db, repo, pr, branch, reading } = deps;
  const checkout: LiveCheckout = { dir: reading.dir, repo: activeRepo().productRepoPath, user: reading.user };
  // The requests undone since the last change, for the agent to know.
  let undone: string[] = [];

  const settle = () => settleChanges(checkout);

  const change = async (c: StoredChange): Promise<Done> => {
    const free = await whileWorkshopFree(reading.dir, async () => {
      await markChanges(checkout, { owner: c.askedBy, pr });

      const edited = new Set<string>();
      try {
        const prFiles = c.path ? await deps.filesAt(c.headSha) : [];
        const result = await deps.ask(
          changeText(
            c,
            prFiles.find((f) => f.path === c.path),
            undone,
            subjectRule(await branchSubjects(reading.dir, branch)),
          ),
          (path) => edited.add(path),
        );
        undone = [];
        if (!result.ok) {
          await dropEdits(checkout, [...edited]);
          await finishChange(db, c.id, { status: 'failed', error: result.reply.split('\n')[0] || 'el agente no respondió' });
          return;
        }

        const { text, subject } = changeReply(result.reply);
        // Without who asked or that it was ronin: a commit in the team's repository says neither.
        const body = '';
        const made = await commitAsked(checkout, {
          edited,
          subject,
          body,
          branch,
          label: `compañero ${repo}#${pr}`,
          fix: (output) => deps.ask(hookText(output), (path) => edited.add(path)),
        });
        if (!made) {
          await finishChange(db, c.id, { status: 'nothing', reply: text });
          return;
        }

        await finishChange(db, c.id, { status: 'done', reply: text, subject, commitSha: made.sha, files: made.files });
        log.info(`compañero ${repo}#${pr}: cambio ${made.sha.slice(0, 7)} de ${c.askedBy} (${made.files.length} archivos), sin subir`);
      } catch (error) {
        log.error(`compañero ${repo}#${pr}: el cambio de ${c.askedBy} falló`, error);
        await dropEdits(checkout, [...edited]).catch(() => {});
        await finishChange(db, c.id, { status: 'failed', error: firstLine(error) });
      } finally {
        await settle().catch(() => {});
      }
    });
    if (free) return 'done';

    await finishChange(db, c.id, { status: 'pending' });

    return 'busy';
  };

  // The PR now, with its head on origin fetched into the shared repo.
  const prNow = async () => {
    await host().exec('git', ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { cwd: activeRepo().productRepoPath });
    const code = await codeOf(repo);

    return code.code.getChange(code.change(pr));
  };

  // What's done with the ones kept apart (#1028).
  const onKept = async (a: StoredAction): Promise<string | null> => {
    const kept = await keptChanges(db, repo, pr);
    if (!kept.length) throw new SendRefused('no hay cambios apartados');

    const apart = keptBranch(branch);
    switch (a.action) {
      case 'bring': {
        if (await workshopChanges(reading.dir)) throw new SendRefused('hay cambios sin enviar: antes de traer los apartados, se envían o se descartan');

        const brought = await bringCommits(checkout, { branch, kept: apart, shas: kept.map((c) => c.commitSha!) });
        await markWorkshopChanges(reading.dir, { owner: kept[0]!.askedBy, base: brought.base, pr });
        await broughtBack(db, repo, pr, new Map(kept.map((c, i) => [c.id, brought.shas[i]!])));
        await dropBranch(activeRepo().productRepoPath, apart).catch((error) => log.error(`compañero ${repo}#${pr}: no se pudo borrar ${apart}`, error));
        log.info(`compañero ${repo}#${pr}: ${a.askedBy} trajo de vuelta ${kept.length} cambios de ${apart}`);

        return null;
      }
      case 'redo':
        await closeKept(db, repo, pr, { headSha: (await prNow()).headSha });
        await dropBranch(activeRepo().productRepoPath, apart).catch((error) => log.error(`compañero ${repo}#${pr}: no se pudo borrar ${apart}`, error));
        log.info(`compañero ${repo}#${pr}: ${a.askedBy} pidió de nuevo ${kept.length} cambios apartados`);

        return null;
      default:
        await dropBranch(activeRepo().productRepoPath, apart);
        await closeKept(db, repo, pr, null);
        log.info(`compañero ${repo}#${pr}: ${a.askedBy} descartó ${kept.length} cambios apartados`);

        return null;
    }
  };

  const doAction = async (a: StoredAction): Promise<string | null> => {
    if (a.action === 'bring' || a.action === 'drop' || a.action === 'redo') return onKept(a);

    const marks = await workshopChanges(reading.dir);
    const pending = await pendingChanges(db, repo, pr);
    if (!marks || !pending.length) {
      await settle();
      throw new SendRefused('no hay cambios sin enviar');
    }

    switch (a.action) {
      case 'send': {
        const now = await prNow();
        if (now.state !== 'open') throw new SendRefused('el pull request ya no está abierto');

        const sha = await sendCommits(checkout, {
          base: marks.base,
          head: now.headSha,
          headRef: branch,
          squash: a.squash && !a.intoSha ? { message: a.message ?? pending[0]!.subject ?? 'Cambios pedidos desde el tablero' } : null,
          into: a.intoSha,
        });
        await closeChanges(db, repo, pr, 'sent');
        await markWorkshopChanges(reading.dir, null);
        log.info(
          `compañero ${repo}#${pr}: ${a.askedBy} envió ${pending.length} cambios${a.intoSha ? ` dentro de ${a.intoSha.slice(0, 7)}` : ''}, ${sha.slice(0, 7)}`,
        );

        return sha;
      }
      case 'discard':
        await discardCommits(checkout, marks.base);
        await closeChanges(db, repo, pr, 'discarded');
        await markWorkshopChanges(reading.dir, null);
        log.info(`compañero ${repo}#${pr}: ${a.askedBy} descartó ${pending.length} cambios`);

        return null;
      case 'undo': {
        const last = pending[pending.length - 1]!;
        if (last.askedBy !== a.askedBy) throw new SendRefused('el último cambio es de otra persona');
        if (a.message && a.message !== last.id) throw new SendRefused('hubo otro cambio después del que se pidió deshacer');

        await undoCommit(checkout, last.commitSha!);
        await undoneChange(db, last.id);
        undone.push(last.request);
        await settle();

        return last.id;
      }
      case 'keep': {
        const kept = keptBranch(branch);
        await keepCommits(checkout, { base: marks.base, branch: kept });
        await closeChanges(db, repo, pr, 'kept', `pasó a la rama ${kept}`);
        await markWorkshopChanges(reading.dir, null);
        log.info(`compañero ${repo}#${pr}: ${pending.length} cambios sin enviar pasaron a ${kept}${a.message ? `, para ${a.message}` : ''}`);

        return kept;
      }
    }
  };

  const action = async (a: StoredAction): Promise<Done> => {
    let outcome: { result: string | null } | { error: string } = { error: 'no se hizo' };
    const free = await whileWorkshopFree(reading.dir, async () => {
      try {
        outcome = { result: await doAction(a) };
      } catch (error) {
        if (!(error instanceof SendRefused)) log.error(`compañero ${repo}#${pr}: no se pudo ${a.action}`, error);
        outcome = { error: firstLine(error) };
      }
    });
    await finishAction(db, repo, pr, a.id, free ? outcome : 'again');

    return free ? 'done' : 'busy';
  };

  return { change, action };
}
