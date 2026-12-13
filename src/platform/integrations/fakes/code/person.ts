import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { DiffSpot, PendingReview, PendingReviews, Reaction, Reactions, ReviewVerdict, ViewedFiles } from '@platform/integrations/contract/code-review.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { FakeCode } from '../code.js';
import type { ProjectRef } from '@platform/integrations/contract/code.js';
import { changeOfComment, checkSpot, findComment, findThread } from './review.js';
import type { StoredChange } from './types.js';

// What's a person's own on a change of the fake code host (code.ts): their
// pending review, the files they marked as viewed, and reactions.

const STATE_OF = { approve: 'approved', request_changes: 'changes_requested', comment: 'commented' } as const;

export class FakePendingReviews implements PendingReviews {
  constructor(private readonly fake: FakeCode) {}

  async pendingReview(ref: ExternalRef, as: IdentityRef): Promise<PendingReview | null> {
    this.fake.failures.check('pendingReview');

    const change = this.fake.find(ref);
    const review = change.pending.get(as.id);
    if (!review) return null;

    const mine = change.comments.filter((c) => c.pendingOf === as.id);
    const threads = change.threads.flatMap((t) => {
      const all = change.comments.filter((c) => c.thread === t.ref.id && (c.pendingOf === null || c.pendingOf === as.id));
      const pending = mine.filter((c) => c.thread === t.ref.id);
      if (pending.length === 0) return [];

      return [
        {
          ref: t.ref,
          path: t.path,
          subject: t.subject,
          side: t.side,
          line: t.line,
          startLine: t.startLine,
          originalLine: t.line,
          isNew: pending.length === all.length,
          comments: pending.map((c) => ({ ref: c.ref, body: c.body, createdAt: c.createdAt })),
        },
      ];
    });

    return { ref: review.ref, threads };
  }

  async addPendingComment(ref: ExternalRef, as: IdentityRef, spot: DiffSpot, body: string): Promise<ExternalRef> {
    this.fake.failures.check('addPendingComment');

    const change = this.fake.find(ref);
    const checked = checkSpot(this.fake, change, spot);
    this.start(change, as, checked.commitSha!);

    return this.fake.addComment(change, body, { author: as, spot: checked, pendingOf: as.id });
  }

  async addPendingReply(ref: ExternalRef, thread: ExternalRef, as: IdentityRef, body: string): Promise<ExternalRef> {
    this.fake.failures.check('addPendingReply');

    const change = this.fake.find(ref);
    const found = findThread(change, thread);
    this.start(change, as, this.fake.headOf(change.repo, change.branch)!);

    return this.fake.addComment(change, body, { author: as, thread: found.ref.id, pendingOf: as.id });
  }

  async editPendingComment(ref: ExternalRef, comment: ExternalRef, as: IdentityRef, body: string): Promise<void> {
    this.fake.failures.check('editPendingComment');

    const change = this.fake.find(ref);
    const found = this.mine(change, comment, as);
    if (found.body !== body) this.fake.touch(change, () => (found.body = body));
  }

  async deletePendingComment(ref: ExternalRef, comment: ExternalRef, as: IdentityRef): Promise<void> {
    this.fake.failures.check('deletePendingComment');

    const change = this.fake.find(ref);
    const found = this.mine(change, comment, as);
    this.fake.touch(change, () => change.comments.splice(change.comments.indexOf(found), 1));
  }

  async submitPendingReview(ref: ExternalRef, as: IdentityRef, verdict: ReviewVerdict, body: string): Promise<ExternalRef> {
    this.fake.failures.check('submitPendingReview');

    const change = this.fake.find(ref);
    const review = change.pending.get(as.id);
    if (!review) throw new IntegrationError('not_found', `${as.login ?? as.id} no tiene una revisión pendiente en ${change.id}`);
    if (verdict !== 'comment') this.fake.mustBePerson(as, 'aprobar o pedir cambios');

    for (const c of change.comments) if (c.pendingOf === as.id) c.pendingOf = null;
    change.pending.delete(as.id);

    return this.fake.addReview(change, { author: as, state: STATE_OF[verdict], body, commitSha: review.commitSha });
  }

  async discardPendingReview(ref: ExternalRef, as: IdentityRef): Promise<void> {
    this.fake.failures.check('discardPendingReview');

    const change = this.fake.find(ref);
    if (!change.pending.has(as.id)) return;

    this.fake.touch(change, () => {
      change.comments = change.comments.filter((c) => c.pendingOf !== as.id);
      change.threads = change.threads.filter((t) => change.comments.some((c) => c.thread === t.ref.id));
      change.pending.delete(as.id);
    });
  }

  private start(change: StoredChange, as: IdentityRef, commitSha: string): void {
    if (change.pending.has(as.id)) return;

    const id = this.fake.newId(`${change.id}/r`);
    change.pending.set(as.id, { ref: { connectionId: this.fake.connectionId, kind: 'review', id }, commitSha });
  }

  private mine(change: StoredChange, comment: ExternalRef, as: IdentityRef) {
    const found = findComment(change, comment);
    if (found.pendingOf !== as.id) throw new IntegrationError('not_found', `${comment.id} no está en la revisión pendiente de ${as.login ?? as.id}`);

    return found;
  }
}

// A file marked as viewed stays so while its text in the head is the one
// it had then.
export class FakeViewedFiles implements ViewedFiles {
  constructor(private readonly fake: FakeCode) {}

  async viewedFiles(ref: ExternalRef, as: IdentityRef): Promise<string[]> {
    this.fake.failures.check('viewedFiles');

    const change = this.fake.find(ref);
    const tree = this.fake.commits.get(this.fake.headOf(change.repo, change.branch)!)?.tree;
    const marked = change.viewed.get(as.id) ?? new Map<string, string | null>();

    return [...marked].filter(([path, text]) => (tree?.get(path) ?? null) === text).map(([path]) => path);
  }

  async setFileViewed(ref: ExternalRef, as: IdentityRef, path: string, viewed: boolean): Promise<void> {
    this.fake.failures.check('setFileViewed');

    const change = this.fake.find(ref);
    const marked = change.viewed.get(as.id) ?? new Map<string, string | null>();
    if (viewed) marked.set(path, this.fake.commits.get(this.fake.headOf(change.repo, change.branch)!)?.tree.get(path) ?? null);
    else marked.delete(path);
    change.viewed.set(as.id, marked);
  }
}

export class FakeReactions implements Reactions {
  constructor(private readonly fake: FakeCode) {}

  async react(on: ExternalRef | ProjectRef, comment: ExternalRef, content: string): Promise<void> {
    this.fake.failures.check('react');

    const found = findComment(changeOfComment(this.fake, on, comment), comment);
    const by = this.fake.actor.identity;
    if (!by) throw new IntegrationError('invalid', 'la conexión no tiene una cuenta con la que reaccionar');
    if (found.reactions.some((r) => r.content === content && r.by.id === by.id)) return;

    found.reactions.push({ content, by, at: this.fake.clock.now() });
  }

  async reactionsOf(on: ExternalRef | ProjectRef, comment: ExternalRef): Promise<Reaction[]> {
    this.fake.failures.check('reactionsOf');

    return findComment(changeOfComment(this.fake, on, comment), comment).reactions.map((r) => ({ ...r }));
  }
}
