import type { ItemCommand } from '@apps/dashboard/src/api.js';
import type { ItemDetail } from '@apps/dashboard/src/shell/hooks.js';
import type { Doc } from '@apps/dashboard/src/pages/item/model.js';

export type Comment = Doc['comments'][number];
export type Review = NonNullable<Doc['reviews']>[number];
export type Thread = NonNullable<Doc['threads']>[number];
export type Entry =
  | { kind: 'comment'; at: string; c: Comment }
  | { kind: 'review'; at: string; r: Review }
  | { kind: 'thread'; at: string; t: Thread }
  | { kind: 'command'; at: string; cmd: ItemCommand };

// The conversation, newest first (#659): general comments and a PR's
// reviews (the server leaves out the ones that are only a marker), its review threads,
// each thread where its first comment falls, and what was asked of ronin
// from the tablero, read from ronin's own database (the commands), never
// written on GitHub.
export function conversation(doc: Doc, commands: ItemCommand[] = []): Entry[] {
  return [
    ...doc.comments.map((c): Entry => ({ kind: 'comment', at: c.createdAt, c })),
    ...(doc.reviews ?? []).map((r): Entry => ({ kind: 'review', at: r.submittedAt, r })),
    ...(doc.threads ?? []).map((t): Entry => ({ kind: 'thread', at: t.comments[0].createdAt, t })),
    ...commands.map((cmd): Entry => ({ kind: 'command', at: cmd.createdAt, cmd })),
  ].sort((a, b) => b.at.localeCompare(a.at));
}

// An issue's body without the slices' checklist ronin writes in it
// (platform/integrations/github/checklist.ts), also with the names from
// before #1208. A section where a person
// wrote something else stays as it is.
export function withoutSlices(body: string): string {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => /^## (Partes|Slices)\s*$/.test(line));
  if (start < 0) return body;

  const next = lines.findIndex((line, i) => i > start && /^#{1,2} /.test(line));
  const end = next < 0 ? lines.length : next;
  const ronins = lines.slice(start + 1, end).every((line) => /^\s*(- \[[ xX]\] (Parte|Slice) \d+: .*|<!--.*-->)?\s*$/.test(line));

  return ronins ? [...lines.slice(0, start), ...lines.slice(end)].join('\n') : body;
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
