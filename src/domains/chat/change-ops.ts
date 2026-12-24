import type { Db } from '@platform/db/db.js';
import { readyHeldWorkshop, whileWorkshopFree } from '@platform/agents/workshop.js';
import type { AgentUser } from '@platform/agents/agent-user.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { headSha, type LiveCheckout } from '@platform/git/live-checkout.js';
import { dropEdits } from '@platform/git/workshop-commits.js';
import { branchSubjects, subjectRule } from '@platform/git/commit-style.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { log } from '@platform/logger.js';
import { openChangeOfBranch } from '@domains/model/open-changes.js';
import { changeRefusal, finishChange } from '@domains/review/companion/changes-store.js';
import { changeUnderWay, startChatChange } from '@domains/review/companion/chat-changes.js';
import { commitAsked, markChanges, settleChanges } from '@domains/review/companion/commit.js';
import { changeReply, hookText } from '@domains/review/companion/prompts.js';
import type { ChangeOps, ChangeWork } from './change.js';

// The workshop of the item's branch for a session in Cambiar (#1079): held
// while its turn runs, as a run of ronin or a change of the companion holds
// it, and each answer's commit recorded in `pr_changes`, with the message
// that asked for it. They're sent, discarded or kept apart as the
// companion's are.

export interface ChangeAt {
  db: Db;
  repo: string;
  branch: string;
  dir: string;
  user: AgentUser | null;
  conversation: string;
  label: string;
}

const firstLine = (error: unknown) => (error as Error).message.split('\n')[0]!.slice(0, 300);

export function changeOps(at: ChangeAt): ChangeOps {
  const { db, repo, branch, dir } = at;
  const checkout: LiveCheckout = { dir, repo: activeRepo().productRepoPath, user: at.user };
  let pr: number | null = null;
  // The open change of the branch, once. As the base has it: a rate limit of
  // GitHub doesn't stop the turn. GitHub is asked only when it isn't there,
  // and says whether it's still open when the commits are sent (companion/changes.ts).
  const prOf = async (): Promise<number | null> => {
    if (pr !== null) return pr;

    pr = await openChangeOfBranch(repo, branch, db);
    if (pr !== null) return pr;

    const code = await codeOf(repo);
    const [open] = await code.code.listChanges(code.project, { branch, first: 1 });
    pr = open?.number ?? null;

    return pr;
  };

  return {
    refused: async (login) => {
      const number = await prOf();

      return number === null ? 'la rama ya no tiene un cambio abierto' : changeRefusal(db, repo, number, login);
    },
    hold: (fn) =>
      whileWorkshopFree(dir, async () => {
        await readyHeldWorkshop(dir, branch, at.label);
        await fn();
      }),
    holder: async () => {
      const run = await db
        .selectFrom('runs')
        .select('task_type')
        .where('repo', '=', repo)
        .where('worktree', '=', dir)
        .where('ended_at', 'is', null)
        .orderBy('started_at', 'desc')
        .limit(1)
        .executeTakeFirst();
      if (run) return `Espera a que termine la corrida de ${run.task_type}; después sigue solo.`;

      const number = await prOf();
      const change = number === null ? null : await changeUnderWay(db, repo, number);
      if (change?.chat) return `Espera a que termine el cambio que ${change.by} pidió en el chat; después sigue solo.`;
      if (change) return `Espera a que termine el cambio que ${change.by} le pidió al compañero; después sigue solo.`;

      return 'Espera a que se libere la rama; después sigue solo.';
    },
    subjectRule: async () => subjectRule(await branchSubjects(dir, branch)),
    begin: async ({ login, n, request }) => {
      const number = (await prOf())!;
      await markChanges(checkout, { owner: login, pr: number });
      const id = await startChatChange(db, { repo, pr: number, headSha: await headSha(checkout), request, by: login, conversation: at.conversation, n });

      return work(id, login);
    },
  };

  function work(id: string, login: string): ChangeWork {
    const edited = new Set<string>();

    return {
      onEdit: (path) => void edited.add(path),
      commit: async (reply, fix) => {
        const { text, subject } = changeReply(reply);
        try {
          const made = await commitAsked(checkout, {
            edited,
            subject,
            // Without who asked or that it was ronin: a commit in the team's repository says neither.
            body: '',
            branch,
            label: `${at.label}, cambio de ${login}`,
            fix: (output) => fix(hookText(output)),
          });
          if (!made) {
            await finishChange(db, id, { status: 'nothing', reply: text });

            return { text, line: null };
          }

          await finishChange(db, id, { status: 'done', reply: text, subject, commitSha: made.sha, files: made.files });
          log.info(`${at.label}: cambio ${made.sha.slice(0, 7)} de ${login} (${made.files.length} archivos), sin enviar`);

          return { text, line: `Quedó en el commit \`${made.sha.slice(0, 7)}\`, sin enviar: «${subject}».` };
        } catch (error) {
          log.error(`${at.label}: no se pudo hacer el commit del cambio de ${login}`, error);
          await dropEdits(checkout, [...edited]).catch(() => {});
          await finishChange(db, id, { status: 'failed', error: firstLine(error) });

          return { text, line: `No se pudo hacer el commit: ${firstLine(error)}. Lo que cambió ronin se descartó.` };
        } finally {
          await settleChanges(checkout).catch(() => {});
        }
      },
      drop: async (why) => {
        await dropEdits(checkout, [...edited]).catch((error: unknown) => log.error(`${at.label}: no se pudo descartar lo que escribió`, error));
        await finishChange(db, id, { status: 'failed', error: why });
        await settleChanges(checkout).catch(() => {});
      },
    };
  }
}
