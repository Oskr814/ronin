import type { Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { notifyChange } from '@platform/events/changes.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import type { Upload } from '@platform/agents/conversation/attachments.js';
import { can } from '@domains/access/team.js';
import { PERM_REFUSAL } from '@domains/access/visible.js';
import type { Access } from '@domains/access/types.js';
import { settleCards } from '@domains/chat/actions/store.js';
import { adoptRepoIssue, adoptTrackerWork } from '@domains/model/tracker-work.js';
import { refKey } from '@domains/model/keys.js';
import { branchIdOf, specBranch } from '@domains/model/stack.js';
import { AttachmentRefused, keepAttachments, refusalOf } from '@domains/spec/attachments.js';
import { start } from '@domains/spec/lifecycle.js';
import { announce } from '@domains/spec/milestones.js';
import { createSession, getSession, SpecTaken, type SpecSession } from '@domains/spec/store.js';
import { addMessage } from '@domains/spec/store-messages.js';
import { freeSpecDir, localSpecDir, specRepoOf } from '@domains/spec/local.js';
import { issueOfItem } from '@apps/api/dashboard/items/service.js';
import { forgetOpen, trackerIssue } from '@apps/api/dashboard/items/tracker.js';
import { specOffered } from './offered.js';

// Asking for an issue's spec (#772): from its page (POST /api/spec), and
// from a card of the chat that a blocked issue becomes one (#1085), as the
// person. Its first message is what they said to start with, or nothing:
// ronin analyzes the issue.

export const MAX_SPEC_TEXT = 20_000;

export interface SpecAsked {
  item: string;
  text?: string;
  app?: string | null;
  files?: Upload[];
}

export async function askSpec(db: Db, who: { login: string; access: Access }, asked: SpecAsked): Promise<SpecSession> {
  const found = await issueOfItem(who.access, asked.item);
  if (!found) throw new DomainError('el spec se pide desde un issue', { status: 404 });
  const repo = found.entry.productRepo;
  if (!can(who.access, repo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });
  const text = (asked.text ?? '').trim();
  if (text.length > MAX_SPEC_TEXT) throw new DomainError('El mensaje es demasiado largo.');
  const files = asked.files ?? [];
  const tooMany = refusalOf(files);
  if (tooMany) throw new DomainError(tooMany);

  const { login } = who;
  const ref = found.ref;
  // A tracker's issue the model doesn't have yet (#699): it enters it, not delegated, as the old /spec did.
  if (ref.kind === 'work' && ref.pending) {
    const ext = await trackerIssue(found.entry, ref.pending.workspace, ref.tracker.id);
    found.workId = (await adoptTrackerWork(db, repo, ext, login, { origin: 'spec' })).id;
    found.title = ext.title;
  }
  const issueNumber = ref.kind === 'issue' ? ref.number : null;
  const issue = issueNumber !== null ? String(issueNumber) : branchIdOf(ref.kind === 'work' ? ref.key : '');
  // A GitHub issue of a repo whose issues are GitHub's goes into the model, as the old /spec did.
  let workId = found.workId;
  if (issueNumber !== null && !workId) {
    const adopted = await adoptRepoIssue(db, repo, issueNumber, { origin: 'spec', by: login }).catch((error) => {
      log.error(`spec ${repo}#${issueNumber}: no se pudo tener el issue en el modelo`, error);
      return false;
    });
    if (adopted) workId = await workIdOf(db, repo, issueNumber);
  }
  // An issue just opened isn't in the page's list yet: its title, which names the spec's folder, is the model's.
  if (!found.title && workId) {
    const work = await db.selectFrom('works').select('title').where('id', '=', workId).executeTakeFirst();
    found.title = work?.title ?? '';
  }

  const specRepo = await specRepoOf(db, repo);
  let session: SpecSession;
  try {
    session = await createSession(db, {
      repo,
      issue,
      issueNumber,
      issueKey: ref.kind === 'work' ? ref.key : `${repo}#${issueNumber}`,
      workId: workId ?? null,
      item: asked.item,
      appName: (asked.app ?? '').trim() || null,
      requestedBy: login,
      branch: specBranch(issue),
      // In the workspace's specs git (#1141), with no branch nor pull request in the repo.
      specDir: await freeSpecDir(db, specRepo, localSpecDir(repo, found.title)),
      specRepo,
    });
  } catch (error) {
    if (error instanceof SpecTaken) throw new DomainError(error.message, { status: 409 });
    throw error;
  }
  try {
    const attachments = await keepAttachments(session.id, files);
    // The analysis too reads the issues and repositories this one names (#1146).
    const offered = await specOffered(db, who, session.item);
    await addMessage(db, session, { author: login, text, status: 'queued', attachments, offered });
  } catch (error) {
    if (error instanceof AttachmentRefused) throw new DomainError(error.message);
    throw error;
  }

  start(session);
  void withActiveRepo(found.entry, () => announce(db, session, { kind: 'started', by: login }));
  // The sidebar shows it at once; a tracker's issue it took leaves that list.
  notifyChange({ type: 'github', repo });
  forgetOpen();
  // Asked from the page, the chat's cards that asked for the same are done (#1081).
  const pages = [...new Set([asked.item, `${repo}#${issue}`])];
  await settleCards(db, repo, pages, 'spec', login).catch((error: unknown) => log.error(`chat: no se pudieron cerrar las tarjetas de spec en ${repo}`, error));
  log.info(`tablero: ${login} pidió el spec de ${session.issueKey}`);

  return (await getSession(db, session.id))!;
}

async function workIdOf(db: Db, repo: string, number: number): Promise<string | null> {
  const row = await db
    .selectFrom('external_refs')
    .select('entity_id')
    .where('entity_type', '=', 'work')
    .where('kind', '=', 'work')
    .where('external_id', '=', refKey(repo, number))
    .executeTakeFirst();

  return row?.entity_id ?? null;
}
