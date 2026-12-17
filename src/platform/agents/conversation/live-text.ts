// ronin's answer as it's written (#931), in any conversation: what the
// agent writes reaches the page as it comes (what was added since the
// last), and is kept in the message every so often, for a page that opens
// halfway. What it says between steps goes too, one after the other, like
// an agent's conversation; the block at the end isn't shown.

const PUBLISH_MS = 120;
const SAVE_MS = 2_000;
// The bus caps a notice at 8000 bytes: a longer addition goes in pieces.
const PIECE = 3_000;

// What was added to answer `n`, from that position of its text on.
export interface TextPiece {
  n: number;
  from: number;
  add: string;
}

// Where it goes: each conversation says its event and its message.
export interface LiveTextSink {
  publish(piece: TextPiece): void;
  save(n: number, text: string): Promise<void>;
}

// What of the text so far the page shows: up to the block.
export function shownText(text: string): string {
  const cut = text.indexOf('<!--');

  return (cut >= 0 ? text.slice(0, cut) : text).trimEnd();
}

export class LiveText {
  private n: number | null = null;
  private sent = '';
  private latest = '';
  private savedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly sink: LiveTextSink) {}

  // The answer whose text comes now.
  start(n: number): void {
    this.end();
    this.n = n;
    this.sent = '';
    this.latest = '';
    this.savedAt = Date.now();
  }

  // The agent's text so far: what's new goes out soon.
  update(text: string): void {
    const shown = shownText(text);
    if (this.n === null || shown === this.latest) return;
    this.latest = shown;
    this.timer ??= setTimeout(() => this.flush(), PUBLISH_MS);
  }

  // What was shown so far: an answer stopped halfway keeps it.
  get text(): string {
    return this.latest;
  }

  // No more text for this answer: the message itself says the rest.
  end(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.n = null;
  }

  private flush(): void {
    this.timer = null;
    const n = this.n;
    if (n === null) return;

    // What was added, or all of it again when the agent started another message.
    const from = this.latest.startsWith(this.sent) ? this.sent.length : 0;
    const add = this.latest.slice(from);
    for (let at = 0; at < add.length || (at === 0 && from === 0); at += PIECE) {
      this.sink.publish({ n, from: from + at, add: add.slice(at, at + PIECE) });
    }
    this.sent = this.latest;

    if (Date.now() - this.savedAt < SAVE_MS) return;
    this.savedAt = Date.now();
    void this.sink.save(n, this.latest).catch(() => {});
  }
}
