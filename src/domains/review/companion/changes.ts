import type { Db } from '@platform/db/db.js';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { host } from '@platform/host/host.js';
import { markWorkshopChanges, whileWorkshopFree, workshopChanges, type Reading } from '@platform/agents/workshop.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { headSha, type LiveCheckout } from '@platform/git/live-checkout.js';
import { commitChange, discardCommits, dropEdits, keepCommits, SendRefused, sendCommits, undoCommit } from '@platform/git/workshop-commits.js';
import { log } from '@platform/logger.js';
import { changeReply, changeText } from './prompts.js';
import { closeChanges, finishAction, finishChange, pendingChanges, undoneChange, type StoredAction, type StoredChange } from './changes-store.js';

// The changes asked of a PR's companion (#898, part 6), in its process: the
// agent edits the workshop and ronin commits what it wrote, one commit per
// change, without pushing; and what's asked of those commits. All of it
// holding the workshop, so no run works in it meanwhile; while one does,
// the change or the action waits for it ('busy'). The workshop says it has
// changes (markWorkshopChanges) from the first one until they're sent,
// discarded or kept apart: nothing brings it back to origin meanwhile.

export const keptBranch = (headRef: string) => `${headRef}-vivo`;

export interface ChangeDeps {
  db: Db;
  repo: string;
  pr: number;
  branch: string;
  reading: Reading;
  // A turn of the agent, able to edit: each file it writes, to onEdit.
  ask(text: string, onEdit: (path: string) => void): Promise<{ ok: boolean; reply: string; cost: number | null }>;
  filesAt(sha: string): Promise<ChangedFile[]>;
}

type Done = 'done' | 'busy';

const firstLine = (error: unknown) => (error as Error).message.split('\n')[0]!.slice(0, 300);

export function changeHandlers(deps: ChangeDeps) {
  const { db, repo, pr, branch, reading } = deps;
  const checkout: LiveCheckout = { dir: reading.dir, repo: activeRepo().productRepoPath, user: reading.user };
  // The requests undone since the last change, for the agent to know.
  let undone: string[] = [];

  // No changes left: the workshop is free for ronin's runs again.
  const settle = async () => {
    const marks = await workshopChanges(reading.dir);
    if (marks && (await headSha(checkout)) === marks.base) await markWorkshopChanges(reading.dir, null);
  };

  const change = async (c: StoredChange): Promise<Done> => {
    const free = await whileWorkshopFree(reading.dir, async () => {
      if (!(await workshopChanges(reading.dir))) await markWorkshopChanges(reading.dir, { owner: c.askedBy, base: await headSha(checkout) });

      const edited = new Set<string>();
      try {
        const prFiles = c.path ? await deps.filesAt(c.headSha) : [];
        const result = await deps.ask(
          changeText(
            c,
            prFiles.find((f) => f.path === c.path),
            undone,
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
        const made = await commitChange(
          checkout,
          [...edited],
          subject,
          `Pedido por @${c.askedBy} desde el tablero de ronin: ${c.request.split('\n')[0]!.slice(0, 200)}`,
        );
        if (!made) {
          await finishChange(db, c.id, { status: 'nothing', reply: text, costUsd: result.cost });
          return;
        }

        await finishChange(db, c.id, { status: 'done', reply: text, subject, commitSha: made.sha, files: made.files, costUsd: result.cost });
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

  const doAction = async (a: StoredAction): Promise<string | null> => {
    const marks = await workshopChanges(reading.dir);
    const pending = await pendingChanges(db, repo, pr);
    if (!marks || !pending.length) {
      await settle();
      throw new SendRefused('no hay cambios sin enviar');
    }

    switch (a.action) {
      case 'send': {
        const repoDir = activeRepo().productRepoPath;
        await host().exec('git', ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { cwd: repoDir });
        const code = await codeOf(repo);
        const head = (await code.code.getChange(code.change(pr))).headSha;
        const sha = await sendCommits(checkout, {
          base: marks.base,
          head,
          headRef: branch,
          squash: a.squash ? { message: a.message ?? pending[0]!.subject ?? 'Cambios pedidos desde el tablero' } : null,
        });
        await closeChanges(db, repo, pr, 'sent');
        await markWorkshopChanges(reading.dir, null);
        log.info(`compañero ${repo}#${pr}: ${a.askedBy} envió ${pending.length} cambios, ${sha.slice(0, 7)}`);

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
        log.info(`compañero ${repo}#${pr}: ${pending.length} cambios sin enviar pasaron a ${kept}`);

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
