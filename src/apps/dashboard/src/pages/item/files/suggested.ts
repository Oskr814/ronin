import { putInChat } from '@apps/dashboard/src/lib/chat/draft.js';

// A question ronin's presentation suggests (#898, part 3) goes to the chat
// (#959): its text in the box, not sent, and its lines as a chip, for the
// person to read it, change it and send it there.
export function suggestedToChat(item: string, headSha: string, q: { path: string; from?: number; to?: number; question: string }): void {
  const from = q.from ?? q.to;
  const to = q.to ?? q.from;
  // Without lines, the file goes in the text: a chip is of lines.
  if (!from || !to) return putInChat(item, `\`${q.path}\`: ${q.question}`);

  putInChat(item, q.question, { kind: 'code', path: q.path, from: Math.min(from, to), to: Math.max(from, to), sha: headSha });
}
