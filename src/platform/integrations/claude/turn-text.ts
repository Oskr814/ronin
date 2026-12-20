// What a turn wrote so far, from claude's stream (#931, #1167): its earlier
// messages, then the one under way, block by block. A block's pieces add up
// as they come; once the block is done, claude says it whole (an `assistant`
// event) and that text wins over its pieces. A piece that comes twice (the
// same event) counts once, a block that starts again starts from nothing,
// and a subagent's events aren't the session's: none of them can leave the
// text repeated where the answer has it once.

// What the turn wrote: its earlier messages, then the one under way.
export const joined = (...texts: string[]) =>
  texts
    .map((t) => t.trim())
    .filter(Boolean)
    .join('\n\n');

export class TurnText {
  // What it said in the messages before the one under way.
  said = '';
  private blocks = new Map<number, string>();
  private open: number | null = null;
  private seen = new Set<string>();

  // The text so far.
  get text(): string {
    return joined(this.said, this.message());
  }

  // A `stream_event`: true when the text changed.
  stream(event: any): boolean {
    if (event.parent_tool_use_id) return false;

    const uuid = typeof event.uuid === 'string' ? event.uuid : null;
    if (uuid && this.seen.has(uuid)) return false;
    if (uuid) this.seen.add(uuid);

    const e = event.event;
    if (e?.type === 'message_start') {
      this.said = joined(this.said, this.message());
      this.blocks.clear();
      this.open = null;

      return false;
    }

    const index = typeof e?.index === 'number' ? e.index : 0;
    if (e?.type === 'content_block_start' && e.content_block?.type === 'text') {
      const changed = Boolean(this.blocks.get(index));
      this.blocks.set(index, '');
      this.open = index;

      return changed;
    }

    if (e?.type !== 'content_block_delta' || e.delta?.type !== 'text_delta') return false;

    const add = String(e.delta.text ?? '');
    this.blocks.set(index, (this.blocks.get(index) ?? '') + add);
    this.open = index;

    return add.length > 0;
  }

  // An `assistant` event: the text of a block that's done, whole. True when the text changed.
  settle(event: any): boolean {
    if (event.parent_tool_use_id) return false;

    const texts: string[] = (event.message?.content ?? []).filter((b: any) => b?.type === 'text').map((b: any) => String(b.text ?? ''));
    if (!texts.length) return false;

    const before = this.message();
    // One block, the one under way; the whole message, all of it.
    if (texts.length === 1 && this.open !== null) this.blocks.set(this.open, texts[0]!);
    else this.blocks = new Map([[0, texts.join('')]]);

    return this.message() !== before;
  }

  // The text of the message under way, its blocks in order.
  private message(): string {
    return [...this.blocks.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, text]) => text)
      .join('');
  }
}
