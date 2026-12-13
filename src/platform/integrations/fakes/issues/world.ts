import type { ExternalRef, IdempotencyKey, IdentityRef } from '@platform/integrations/contract/common.js';
import type { TaskView } from '@platform/integrations/contract/issues.js';
import type { FakeIssues } from '../issues.js';
import type { StoredWork } from './types.js';

// The people and the outside world, around the fake tracker.
export class FakeIssuesWorld {
  constructor(private readonly fake: FakeIssues) {}

  // `by`: the person who opens it in the tracker.
  createWork(input: { title: string; body?: string; assignee?: IdentityRef | null; stateName?: string; by?: IdentityRef | null }): ExternalRef {
    const work = this.fake.store(input);
    work.createdBy = input.by ?? null;

    return this.fake.refOf(work);
  }

  edit(ref: ExternalRef, patch: { title?: string; body?: string }): void {
    const work = this.fake.find(ref);
    this.fake.touch(work, () => Object.assign(work, patch));
  }

  // Someone moves it to one of the tracker's states, by hand.
  move(ref: ExternalRef, stateName: string): void {
    const work = this.fake.find(ref);
    this.fake.touch(work, () => (work.stateName = stateName));
  }

  // `closedBy`: the key of the change whose merge closed it.
  close(ref: ExternalRef, reason: 'completed' | 'not_planned' = 'completed', closedBy: string | null = null): void {
    this.fake.find(ref).closedBy = closedBy;
    this.move(ref, this.fake.closedStateFor(reason));
  }

  assign(ref: ExternalRef, who: IdentityRef | null): void {
    const work = this.fake.find(ref);
    this.fake.touch(work, () => (work.assignee = who));
  }

  // Someone shows it blocked, or takes the block off, by hand.
  setBlocked(ref: ExternalRef, blocked: boolean): void {
    const work = this.fake.find(ref);
    this.fake.touch(work, () => (work.blocked = blocked));
  }

  // Someone asks for its slices stacked, or stops asking, by hand.
  setStacked(ref: ExternalRef, stacked: boolean): void {
    const work = this.fake.find(ref);
    this.fake.touch(work, () => (work.stacked = stacked));
  }

  comment(ref: ExternalRef, body: string, author: IdentityRef): ExternalRef {
    return this.addComment(this.fake.find(ref), body, null, author);
  }

  propose(ref: ExternalRef, by: IdentityRef | null = null): void {
    this.fake.propose(ref, by);
  }

  comments(ref: ExternalRef): { ref: ExternalRef; body: string; author: IdentityRef | null }[] {
    return this.fake.find(ref).comments.map((c) => ({ ref: c.ref, body: c.body, author: c.author }));
  }

  // What ronin created it with, beyond what the contract reads back.
  created(ref: ExternalRef): { labels: string[]; project: string | null } {
    const work = this.fake.find(ref);
    return { labels: [...work.labels], project: work.project };
  }

  // Who wrote it: the connection's account, or the person createAs wrote it as.
  createdBy(ref: ExternalRef): IdentityRef | null {
    return this.fake.find(ref).createdBy;
  }

  // With planning: the tracker's project and cycle it's in.
  planned(ref: ExternalRef): { projectId?: string; cycleId?: string } {
    return { ...this.fake.find(ref).planned };
  }

  tasks(ref: ExternalRef): TaskView[] {
    return this.fake.find(ref).tasks.map((t) => ({ ...t }));
  }

  /** @internal */ addComment(work: StoredWork, body: string, key: IdempotencyKey | null, author: IdentityRef | null): ExternalRef {
    const id = this.fake.nextCommentId();
    const ref: ExternalRef = { connectionId: this.fake.connectionId, kind: 'comment', id, url: `${this.fake.urlOf(work)}#comment-${id}` };
    this.fake.touch(work, () => work.comments.push({ ref, body, key, author, at: this.fake.now() }));

    return ref;
  }
}
