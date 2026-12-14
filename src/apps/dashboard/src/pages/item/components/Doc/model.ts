import type { ItemCommand } from '@apps/dashboard/src/api.js';
import type { ItemDetail } from '@apps/dashboard/src/shell/hooks.js';
import type { Doc } from '@apps/dashboard/src/pages/item/model.js';
import { reviewSaysSomething, visibleMarkdown } from '@platform/integrations/contract/change-body.js';

export type Comment = Doc['comments'][number];
export type Review = NonNullable<Doc['reviews']>[number];
export type Thread = NonNullable<Doc['threads']>[number];
export type Entry =
  | { kind: 'comment'; at: string; c: Comment }
  | { kind: 'review'; at: string; r: Review }
  | { kind: 'thread'; at: string; t: Thread }
  | { kind: 'command'; at: string; cmd: ItemCommand };

// The conversation, newest first (#659): general comments, a PR's reviews
// (those that say something — not an HTML comment), its review threads,
// each thread where its first comment falls, and what was asked of ronin
// from the tablero, read from ronin's own database (the commands), never
// written on GitHub.
export function conversation(doc: Doc, commands: ItemCommand[] = []): Entry[] {
  return [
    ...doc.comments.filter((c) => visibleMarkdown(c.body)).map((c): Entry => ({ kind: 'comment', at: c.createdAt, c })),
    ...(doc.reviews ?? []).filter((r) => reviewSaysSomething(r.body, r.state)).map((r): Entry => ({ kind: 'review', at: r.submittedAt, r })),
    ...(doc.threads ?? []).map((t): Entry => ({ kind: 'thread', at: t.comments[0].createdAt, t })),
    ...commands.map((cmd): Entry => ({ kind: 'command', at: cmd.createdAt, cmd })),
  ].sort((a, b) => b.at.localeCompare(a.at));
}

// A work of another tracker (#501, B5b), as the issue's page draws it: its
// key and its link to the tracker, its body and its last comments.
export function workDoc(work: ItemDetail['work']): Doc | undefined {
  return (
    work && {
      number: 0,
      title: work.title,
      body: work.body,
      author: '',
      createdAt: '',
      url: work.url,
      state: work.status === 'open' ? 'OPEN' : 'CLOSED',
      comments: work.comments,
    }
  );
}
