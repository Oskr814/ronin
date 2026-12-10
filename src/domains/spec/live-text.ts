import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { updateMessage, type SpecSession } from './store.js';

// ronin's answer as it's written (#931): what the agent writes reaches the
// tablero on the bus as it comes (SPEC_TEXT_EVENT, what was added since the
// last), and is kept in the message every so often, for a page that opens
// halfway. Only the text of an answer: a short line between two steps
// («Sigo con b.txt») is a step, not the answer, and the block at the end
// isn't shown.

export const SPEC_TEXT_EVENT = 'spec-text';

const PUBLISH_MS = 120;
const SAVE_MS = 2_000;
// The bus caps a notice at 8000 bytes: a longer addition goes in pieces.
const PIECE = 3_000;
const MIN_ANSWER = 80;

// What of the text so far the tablero shows: up to the block, once it looks like an answer.
export function shownText(text: string): string {
  const cut = text.indexOf('<!--');
  const shown = (cut >= 0 ? text.slice(0, cut) : text).trimEnd();

  return shown.length >= MIN_ANSWER || shown.includes('\n') ? shown : '';
}

export class LiveText {
  private n: number | null = null;
  private sent = '';
  private latest = '';
  private savedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly db: Db,
    private readonly session: Pick<SpecSession, 'id' | 'repo' | 'issue'>,
  ) {}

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
      const event = {
        type: SPEC_TEXT_EVENT,
        repo: this.session.repo,
        issue: this.session.issue,
        session: this.session.id,
        n,
        from: from + at,
        add: add.slice(at, at + PIECE),
      };
      publishQuietly(this.db, event);
    }
    this.sent = this.latest;

    if (Date.now() - this.savedAt < SAVE_MS) return;
    this.savedAt = Date.now();
    void updateMessage(this.db, this.session, n, { text: this.latest }).catch(() => {});
  }
}
