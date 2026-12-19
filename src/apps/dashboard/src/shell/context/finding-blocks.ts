import type { ThreadEntry } from '@ui/components/conversation/entries.js';
import type { FindingRefShown } from '@ui/components/conversation/ref-label.js';

// The talk about a finding in the chat (#1149, part 3), in a block of its
// own: the messages that added it, ronin's answers to them and the cards
// they left, where the first one is. The rest stays as it was.

interface Message {
  n: number;
  fromAgent: boolean;
  replyTo: number | null;
  refs?: Array<{ kind: string }>;
}

interface Card {
  after: number | null;
}

export type Grouped<M, C, B> =
  { kind: 'entry'; entry: ThreadEntry<M, C, B> } | { kind: 'finding'; finding: FindingRefShown; entries: Array<ThreadEntry<M, C, B>> };

const findingOf = (m: Message): FindingRefShown | undefined => m.refs?.find((r): r is FindingRefShown => r.kind === 'finding');

export function byFinding<M extends Message, C extends Card, B>(entries: Array<ThreadEntry<M, C, B>>): Array<Grouped<M, C, B>> {
  const out: Array<Grouped<M, C, B>> = [];
  const blocks = new Map<string, Extract<Grouped<M, C, B>, { kind: 'finding' }>>();
  // A person's message that added a finding, by its number: the finding.
  const asked = new Map<number, FindingRefShown>();

  const about = (e: ThreadEntry<M, C, B>): FindingRefShown | undefined => {
    if (e.kind === 'card') return e.card.after === null ? undefined : asked.get(e.card.after);
    if (e.kind !== 'message') return undefined;

    const { m } = e;
    if (m.fromAgent) return m.replyTo === null ? undefined : asked.get(m.replyTo);

    const f = findingOf(m);
    if (f) asked.set(m.n, f);

    return f;
  };

  for (const e of entries) {
    const f = about(e);
    if (!f) {
      out.push({ kind: 'entry', entry: e });
      continue;
    }

    const block = blocks.get(f.id);
    if (block) {
      block.entries.push(e);
      continue;
    }

    const made = { kind: 'finding' as const, finding: f, entries: [e] };
    blocks.set(f.id, made);
    out.push(made);
  }

  return out;
}
