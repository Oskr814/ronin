import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import type { SpecAsk } from '@apps/dashboard/src/lib/spec.js';
import { RefChips } from '@apps/dashboard/src/shell/context/RefChips.js';
import { waitNote } from '@ui/components/conversation/entries.js';
import { MessageView, type ThreadParts } from '@ui/components/conversation/Thread.js';

// A change asked live to a prototype (#931), in the spec's conversation: the
// person's message with the prototype it was asked on, and ronin's with the
// version it left. Both as the conversation over the prototype shows them.
export function Ask({ m, item, repo }: { m: SpecAsk; item: string; repo: string }) {
  const parts: ThreadParts = {
    when,
    note: waitNote,
    text: (c) => (c.text ? <Md text={c.text} repo={repo} /> : null),
    above: () => <RefChips refs={m.refs ?? []} item={item} />,
  };

  return <MessageView m={m} parts={parts} />;
}
